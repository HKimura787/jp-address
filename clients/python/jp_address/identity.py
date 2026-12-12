"""Cloud Run identity tokens. Never follow redirects or persist credentials."""
import subprocess

import httpx

import os
from urllib.parse import urlsplit

API_URL = os.environ.get("JP_ADDRESS_API_URL", "").rstrip("/")
METADATA = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity"


class CloudAuth(httpx.Auth):
    def __init__(self, mode: str):
        if mode not in ("user", "service"):
            raise ValueError("mode must be user or service")
        url = urlsplit(API_URL)
        if url.scheme != "https" or not url.hostname or url.username or url.path or url.query or url.fragment:
            raise ValueError("Set JP_ADDRESS_API_URL to the HTTPS origin of your API")
        self.mode = mode

    def token(self) -> str:
        if self.mode == "user":
            try:
                return subprocess.check_output(
                    ["gcloud", "auth", "print-identity-token", "--quiet"],
                    text=True, timeout=30, stderr=subprocess.DEVNULL,
                ).strip()
            except (OSError, subprocess.SubprocessError):
                raise RuntimeError("Google Cloud CLI で gcloud auth login を実行してください") from None
        response = httpx.get(METADATA, headers={"Metadata-Flavor": "Google"},
                             params={"audience": API_URL}, timeout=5,
                             follow_redirects=False, trust_env=False)
        response.raise_for_status()
        return response.text.strip()

    def auth_flow(self, request):
        if request.url.copy_with(path="/", query=None, fragment=None) != httpx.URL(API_URL + "/"):
            raise ValueError("Unexpected API destination")
        token = self.token()
        if token.count(".") != 2:
            raise RuntimeError("Google ID token unavailable")
        request.headers["Authorization"] = "Bearer " + token
        # Cloud Run can remove the signature from the invocation header.
        request.headers["X-JP-Address-Identity"] = "Bearer " + token
        try:
            yield request
        finally:
            request.headers.pop("X-JP-Address-Identity", None)
