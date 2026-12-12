# jp-address Python client

```powershell
pip install .
pip install ".[pandas]"
```

```python
from jp_address import JPAddressClient

with JPAddressClient() as client:
    result = client.normalize("広島県 高原町")
    print(result["components"]["city"])

# LAN deployments may provide the least-privileged read token and a separate
# admin token for explicit dataset refreshes.
client = JPAddressClient(token="read-token", admin_token="admin-token")
```

The client only calls the configured local HTTP endpoint. It does not query a public geocoding service.
