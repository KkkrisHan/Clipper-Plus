const path = require('path');
const fs = require('fs');
const CopyPlugin = require('copy-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const ZipPlugin = require('zip-webpack-plugin');
const package = require('./package.json');
const webpack = require('webpack');
const TerserPlugin = require('terser-webpack-plugin');

function removeDSStore(dir) {
	const files = fs.readdirSync(dir);
	files.forEach(file => {
		const filePath = path.join(dir, file);
		if (fs.statSync(filePath).isDirectory()) {
			removeDSStore(filePath);
		} else if (file === '.DS_Store') {
			fs.unlinkSync(filePath);
		}
	});
}

module.exports = (env, argv) => {
	const browserName = env.BROWSER;
	const targets = ['chromium', 'firefox', 'safari'];
	if (!targets.includes(browserName)) {
		throw new Error(`Invalid BROWSER "${browserName}". Expected one of: ${targets.join(', ')}.`);
	}
	const isProduction = argv.mode === 'production';
	const outputDir = `${isProduction ? 'dist' : 'dev'}_${browserName}`;
	const outputPath = env.OUTPUT_DIR ? path.resolve(env.OUTPUT_DIR) : path.resolve(__dirname, outputDir);
	if (env.OUTPUT_DIR) {
		const folder = path.relative(__dirname, outputPath).split(path.sep)[0].toLowerCase();
		if (!isProduction || browserName !== 'chromium' ||
			targets.some(target => folder === `dist_${target}` || folder === `dev_${target}`)) {
			throw new Error('OUTPUT_DIR requires a separate directory for a Chromium production build.');
		}
	}

	const mainConfig = {
		mode: argv.mode,
		entry: {
			'videomind-style': './src/videomind.scss',
			'content-loader': './src/content-loader.ts',
			popup: './src/core/popup.ts',
			reprocess: './src/videomind/reprocess.ts',
			settings: './src/core/settings.ts',
			highlights: './src/core/highlights.ts',
			'reader-page': './src/core/reader-view.ts',
			content: './src/content.ts',
			background: './src/background.ts',
			style: './src/style.scss',
			highlighter: './src/highlighter.scss',
			reader: './src/reader.scss',
			'reader-script': './src/reader-script.ts'
		},
		output: {
			path: outputPath,
			clean: !env.OUTPUT_DIR,
			filename: '[name].js',
			module: false,
		},
		devtool: isProduction ? false : 'source-map',
		optimization: {
			minimize: true,
			minimizer: [
				new TerserPlugin({
					terserOptions: {
						mangle: false,
						compress: {
							defaults: true,
							global_defs: {
								DEBUG_MODE: !isProduction
							},
							unused: true,
							dead_code: true,
							passes: 2,
							ecma: 2020,
							module: false
						},
						format: {
							ascii_only: true,
							comments: false,
							ecma: 2020
						},
						module: false,
						toplevel: true,
						keep_classnames: true,
						keep_fnames: true
					},
					extractComments: false
				})
			],
			moduleIds: 'named',
			chunkIds: 'named'
		},
		experiments: {
			outputModule: false,
		},
		resolve: {
			extensions: ['.ts', '.js'],
			alias: {
				'./utils/browser-polyfill': path.resolve(__dirname, 'node_modules/webextension-polyfill/dist/browser-polyfill.min.js'),
				'../utils/browser-polyfill': path.resolve(__dirname, 'node_modules/webextension-polyfill/dist/browser-polyfill.min.js')
			}
		},
		module: {
			rules: [
				...(isProduction ? [{
					test: /[\\/]defuddle[\\/]dist[\\/].+\.js$/,
					loader: path.resolve(__dirname, 'scripts/private-extractor.cjs'),
				}] : []),
				{
					test: /\.tsx?$/,
					use: [
						{
							loader: 'ts-loader',
							options: {
								compilerOptions: {
									module: 'ES2020'
								}
							}
						}
					],
					exclude: /node_modules/,
				},
				{
					test: /\.scss$/,
					use: [
						MiniCssExtractPlugin.loader,
						{
							loader: 'css-loader',
							options: {
								sourceMap: !isProduction
							}
						},
						{
							loader: 'sass-loader',
							options: {
								sourceMap: !isProduction
							}
						}
					]
				}
			]
		},
		plugins: [
			new CopyPlugin({
				patterns: [
					{ from: `src/manifest.${browserName}.json`, to: "manifest.json" },
					{ from: "src/popup.html", to: "popup.html" },
					{ from: "src/reprocess.html", to: "reprocess.html" },
					{ from: "src/side-panel.html", to: "side-panel.html" },
					{ from: "src/settings.html", to: "settings.html" },
					{ from: "src/highlights.html", to: "highlights.html" },
					{ from: "src/reader.html", to: "reader.html" },
					{ from: "src/icons", to: "icons", globOptions: { ignore: ["**/*.ts"] } },
					{ from: "node_modules/webextension-polyfill/dist/browser-polyfill.min.js", to: "browser-polyfill.min.js" },
					{ from: "src/flatten-shadow-dom.js", to: "flatten-shadow-dom.js" },
					{
						from: 'src/_locales',
						to: '_locales'
					}
				],
			}),
			new MiniCssExtractPlugin({
				filename: '[name].css'
			}),
			{
				apply: (compiler) => {
					compiler.hooks.afterEmit.tap('RemoveDSStore', (compilation) => {
						if (!env.OUTPUT_DIR) removeDSStore(outputPath);
					});
				}
			},
			new webpack.DefinePlugin({
				'process.env.NODE_ENV': JSON.stringify(argv.mode),
				'DEBUG_MODE': JSON.stringify(!isProduction)
			}),
			...(isProduction && !env.OUTPUT_DIR ? [
				new ZipPlugin({
					path: path.resolve(__dirname, 'builds'),
					filename: `clipper-plus-${package.version}-${browserName}.zip`,
				})
			] : [])
		]
	};

	return [mainConfig];
};
