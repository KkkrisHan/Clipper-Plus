"""Whisper choices shared by Setup, Engine and the native bridge."""

DEFAULT_MODEL = "small"
MODELS = {
    "tiny": ("Tiny", "Fastest, lower accuracy"),
    "base": ("Base", "Recommended for most users"),
    "small": ("Small", "Better accuracy, slower"),
    "medium": ("Medium", "Higher resource requirements"),
    "large-v3": ("Large v3", "Highest resource requirements"),
}


def model_options(current):
    options = [{"id": model, "name": name} for model, (name, _) in MODELS.items()]
    if current not in MODELS:
        options.append({"id": current, "name": current})
    return options
