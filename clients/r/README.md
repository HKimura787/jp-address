# jpaddress

```r
install.packages(c("httr2", "jsonlite"))
R CMD INSTALL clients/r

client <- jpaddress_client()
jpaddress_normalize(client, "広島県 高原町")$result
points <- jpaddress_reverse(client, 35.6895, 139.6917, radius_m = 1000, limit = 5)
print(points$results)
status <- jpaddress_batch_status(client, "<batch-id>")

# LAN deployments can keep read and admin credentials separate:
client <- jpaddress_client(token = "read-token", admin_token = "admin-token")
```

`httr2` and `jsonlite` are required imports. `tibble` is optional through the normal data.frame interface.
