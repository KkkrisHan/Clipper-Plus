"""Keep yt-dlp's HTTP requests on the public IP addresses we checked."""
from urllib.parse import urlsplit

from requests.exceptions import ConnectTimeout, ConnectionError
from urllib3.exceptions import NewConnectionError
from urllib3.util.retry import Retry
from yt_dlp import YoutubeDL
from yt_dlp.downloader import DashSegmentsFD, HlsFD, HttpFD, get_suitable_downloader
from yt_dlp.networking._requests import RequestsHTTPAdapter, RequestsRH, RequestsSession
from yt_dlp.networking.exceptions import RequestError
from yt_dlp.utils.networking import select_proxy

from .downloader import _public_addresses, _target_error, _video_target
from .errors import AppError


class PublicAddressAdapter(RequestsHTTPAdapter):
    def send(self, request, *, proxies=None, **kwargs):
        parsed, host, literal = _video_target(request.url)
        proxy = select_proxy(request.url, proxies or {})
        route = urlsplit(proxy).scheme if proxy else "direct"
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        addresses = _public_addresses(host, port, literal, route)

        # The prepared request is copied only for transport. Redirects and cookies use the original URL.
        pinned = request.copy()
        pinned.video_hostname = host.rstrip(".")
        pinned.headers.pop("Proxy-Authorization", None)
        for index, address in enumerate(addresses):
            authority = f"[{address}]" if ":" in address else address
            if parsed.port is not None:
                authority += f":{port}"
            pinned.url = parsed._replace(netloc=authority, fragment="").geturl()
            # A forwarding HTTP proxy can route by either the absolute URI or Host.
            forwarding = parsed.scheme == "http" and route in {"http", "https"}
            pinned.headers["Host"] = authority if forwarding else parsed.netloc
            try:
                response = super().send(pinned, proxies={"all": proxy} if proxy else {}, **kwargs)
            except (ConnectionError, NewConnectionError) as exc:
                reason = getattr(exc.args[0], "reason", None) if exc.args else None
                before_request = isinstance(exc, (ConnectTimeout, NewConnectionError)) or isinstance(reason, NewConnectionError)
                if not before_request or index == len(addresses) - 1:
                    raise
            else:
                response.url, response.request = request.url, request
                return response

    def get_connection_with_tls_context(self, request, verify, proxies=None, cert=None):
        parsed = urlsplit(request.url)
        proxy = select_proxy(request.url, proxies or {})
        manager = self.proxy_manager_for(proxy) if proxy else self.poolmanager
        # HTTPS uses the checked IP for TCP/CONNECT and the page hostname for SNI and certificate checks.
        tls = {"server_hostname": request.video_hostname} if parsed.scheme == "https" else None
        return manager.connection_from_host(parsed.hostname, parsed.port, parsed.scheme, pool_kwargs=tls)


class PublicAddressRH(RequestsRH):
    def _get_proxies(self, request):
        return self.proxies.copy()

    def _create_instance(self, cookiejar, legacy_ssl_support=None):
        session = RequestsSession()
        adapter = PublicAddressAdapter(
            ssl_context=self._make_sslcontext(legacy_ssl_support=legacy_ssl_support),
            source_address=self.source_address, max_retries=Retry(total=0),
        )
        session.adapters.clear()
        session.headers.clear()
        session.mount("https://", adapter)
        session.mount("http://", adapter)
        session.cookies = cookiejar
        session.trust_env = False
        return session

    def _send(self, request):
        try:
            return super()._send(request)
        except AppError as error:
            raise RequestError(cause=error) from error


class GuardedYoutubeDL(YoutubeDL):
    def build_request_director(self, handlers, preferences=None):
        return super().build_request_director([PublicAddressRH])

    def dl(self, name, info, subtitle=False, test=False):
        downloader = get_suitable_downloader(info.copy(), self.params, to_stdout=name == "-")
        # yt-dlp builds separate options for format probes and omits the FFmpeg restrictions.
        if test and downloader is not HttpFD:
            return False, False
        if downloader not in {HttpFD, HlsFD, DashSegmentsFD}:
            host = _video_target(info["url"])[1] if info.get("url") else "unknown"
            raise _target_error("VIDEO_FORMAT_UNAVAILABLE", "This format requires an unsupported network downloader.",
                                "media_download", host, "unguarded_downloader")
        return super().dl(name, info, subtitle, test)
