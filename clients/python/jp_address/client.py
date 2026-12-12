"""Typed, local-first HTTP client for jp-address."""

from __future__ import annotations

import csv
import io
from typing import Any, Dict, Iterable, Mapping, Optional

import httpx

from .identity import API_URL, CloudAuth


class JPAddressError(RuntimeError):
    """Raised when the server returns a documented error response."""


class JPAddressClient:
    def __init__(
        self,
        base_url: str = "http://127.0.0.1:8787",
        token: Optional[str] = None,
        timeout: float = 30.0,
        admin_token: Optional[str] = None,
    ):
        self.base_url = base_url.rstrip("/")
        self._headers = {"Authorization": f"Bearer {token}"} if token else {}
        # A single admin token is enough for local use; when both are
        # supplied, ordinary reads continue to use the least-privileged one.
        self._admin_headers = {"Authorization": f"Bearer {admin_token or token}"} if (admin_token or token) else {}
        self._client = httpx.Client(base_url=self.base_url, headers=self._headers, timeout=timeout)

    @classmethod
    def cloud(cls, mode: str = "user", timeout: float = 610.0) -> "JPAddressClient":
        """Use the active gcloud user or the attached Cloud Run service account."""
        auth = CloudAuth(mode)
        client = cls(API_URL, timeout=timeout)
        client._client.auth = auth
        return client

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> "JPAddressClient":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def _request(self, method: str, path: str, *, admin: bool = False, **kwargs: Any) -> Dict[str, Any]:
        if admin:
            kwargs.setdefault("headers", self._admin_headers)
        response = self._client.request(method, path, **kwargs)
        if self.base_url == API_URL and (response.is_redirect or response.status_code in (401, 403)):
            raise JPAddressError(f"HTTP {response.status_code}: Google のログインと API の利用権限を確認してください")
        try:
            payload = response.json()
        except ValueError:
            payload = {"text": response.text}
        if not response.is_success:
            raise JPAddressError(f"HTTP {response.status_code}: {payload.get('error', payload)}")
        return payload

    def search(self, query: str, limit: int = 20) -> Dict[str, Any]:
        return self._request("POST", "/v1/search", json={"query": query, "limit": limit})

    def reverse(self, latitude: float, longitude: float, radius_m: float = 1000, limit: int = 5) -> Dict[str, Any]:
        """Find nearby registered points, including all ties at the limit."""
        return self._request("POST", "/v1/reverse", json={
            "latitude": latitude, "longitude": longitude, "radius_m": radius_m, "limit": limit
        })

    def normalize(self, query: str, limit: int = 20, *, kind: Optional[str] = None) -> Dict[str, Any]:
        """Return the selected result and all requested candidates, including route stations."""
        body: Dict[str, Any] = {"query": query, "limit": limit}
        if kind is not None:
            body["kind"] = kind
        return self._request("POST", "/v1/normalize", json=body)

    def dataset(self) -> Dict[str, Any]:
        return self._request("GET", "/v1/dataset")

    def health(self) -> Dict[str, Any]:
        return self._request("GET", "/v1/health")

    def create_batch(
        self,
        rows: Iterable[Mapping[str, Any]],
        address_column: Optional[str] = None,
        output_mode: str = "standard",
        encoding: str = "utf-8",
    ) -> Dict[str, Any]:
        rows = list(rows)
        if not rows:
            raise ValueError("rows must not be empty")
        headers = list(rows[0].keys())
        stream = io.StringIO(newline="")
        writer = csv.DictWriter(stream, fieldnames=headers, lineterminator="\r\n")
        writer.writeheader()
        writer.writerows(rows)
        mapping = {"address": address_column} if address_column else None
        return self._request(
            "POST",
            "/v1/batches",
            json={"csv": stream.getvalue(), "encoding": encoding, "output_mode": output_mode, "column_mapping": mapping},
        )

    def create_batch_csv(
        self,
        csv_bytes: bytes,
        address_column: Optional[str] = None,
        output_mode: str = "standard",
        encoding: Optional[str] = None,
    ) -> Dict[str, Any]:
        files = {"file": ("addresses.csv", csv_bytes, "text/csv")}
        data: Dict[str, str] = {"output_mode": output_mode}
        if address_column:
            data["column_mapping"] = '{"address":' + __import__("json").dumps(address_column, ensure_ascii=False) + "}"
        if encoding:
            data["encoding"] = encoding
        return self._request("POST", "/v1/batches", files=files, data=data)

    def batch_status(self, batch_id: str) -> Dict[str, Any]:
        return self._request("GET", f"/v1/batches/{batch_id}")

    def batch_result(self, batch_id: str) -> bytes:
        response = self._client.get(f"/v1/batches/{batch_id}/result")
        if not response.is_success:
            raise JPAddressError(f"HTTP {response.status_code}: {response.text}")
        return response.content

    def refresh(self) -> Dict[str, Any]:
        return self._request("POST", "/v1/dataset/refresh", admin=True)
