# jp-address Python client

```powershell
pip install .
pip install ".[pandas]"
```

```python
from jp_address import JPAddressClient

with JPAddressClient() as client:
    result = client.normalize("広島県 高原町")["result"]
    print(result["components"]["city"])
    points = client.reverse(35.6895, 139.6917, radius_m=1000, limit=5)
    for point in points["results"]:
        print(point["address"], point["distance_m"], point["point_level"])

# LAN deployments may provide the least-privileged read token and a separate
# admin token for explicit dataset refreshes.
client = JPAddressClient(token="read-token", admin_token="admin-token")
```

The client only calls the configured local HTTP endpoint. It does not query a public geocoding service.
