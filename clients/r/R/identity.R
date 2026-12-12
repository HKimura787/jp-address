api_url <- function() sub("/+$", "", Sys.getenv("JP_ADDRESS_API_URL"))


#' Use a gcloud user or an attached Cloud Run service account
#' @export
jpaddress_cloud <- function(mode = "user") {
  stopifnot(is.character(mode), length(mode) == 1L, mode %in% c("user", "service"))
  if (!grepl("^https://[A-Za-z0-9.-]+(:[0-9]+)?$", api_url())) stop("Set JP_ADDRESS_API_URL to your HTTPS origin")
  client <- jpaddress_client(api_url())
  client$mode <- mode
  client
}

cloud_token <- function(mode) {
  if (identical(mode, "user")) {
    cli <- Sys.which("gcloud")
    if (!nzchar(cli)) stop("Google Cloud CLI が必要です")
    value <- suppressWarnings(system2(cli, c("auth", "print-identity-token", "--quiet"),
                                      stdout = TRUE, stderr = FALSE, timeout = 30))
    if (!is.null(attr(value, "status"))) stop("gcloud auth login を実行してください")
  } else if (identical(mode, "service")) {
    value <- httr2::request("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity") |>
      httr2::req_url_query(audience = api_url()) |>
      httr2::req_headers(`Metadata-Flavor` = "Google") |>
      httr2::req_options(followlocation = FALSE, proxy = "") |>
      httr2::req_timeout(5) |>
      httr2::req_perform() |>
      httr2::resp_body_string()
  } else stop("Unknown authentication mode")
  if (length(value) != 1L || !grepl("^[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$", value))
    stop("Google ID token unavailable")
  value
}

perform_request <- function(client, request, admin = FALSE) {
  token <- if (admin) client$admin_token else client$token
  if (!is.null(client$mode)) {
    if (!identical(client$base_url, api_url())) stop("Unexpected API destination")
    token <- cloud_token(client$mode)
    request <- httr2::req_headers(request, `X-JP-Address-Identity` = paste("Bearer", token))
    request <- httr2::req_options(request, followlocation = FALSE) |> httr2::req_timeout(610)
  }
  if (!is.null(token)) request <- httr2::req_auth_bearer_token(request, token)
  response <- httr2::req_perform(request)
  if (httr2::resp_status(response) >= 300) stop("Unexpected API redirect")
  response
}
