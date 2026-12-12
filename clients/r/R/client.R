#' Create a jp-address client configuration
#' @export
jpaddress_client <- function(base_url = "http://127.0.0.1:8787", token = NULL, admin_token = NULL) {
  if (is.null(admin_token)) admin_token <- token
  list(base_url = sub("/$", "", base_url), token = token, admin_token = admin_token)
}

jpaddress_request <- function(client, method, path, body = NULL, admin = FALSE) {
  request <- httr2::request(paste0(client$base_url, path)) |>
    httr2::req_method(method)
  if (!is.null(body)) request <- httr2::req_body_json(request, body, auto_unbox = TRUE)
  response <- perform_request(client, request, admin)
  httr2::resp_body_json(response, simplifyVector = TRUE)
}

#' Search addresses
#' @export
jpaddress_search <- function(client, query, limit = 20) {
  jpaddress_request(client, "POST", "/v1/search", list(query = query, limit = limit))
}

#' Find nearby registered points, including all ties at the limit
#' @export
jpaddress_reverse <- function(client, latitude, longitude, radius_m = 1000, limit = 5) {
  jpaddress_request(client, "POST", "/v1/reverse", list(
    latitude = latitude, longitude = longitude, radius_m = radius_m, limit = limit
  ))
}

#' Normalize one address
#' @export
jpaddress_normalize <- function(client, query, limit = 20, kind = NULL) {
  body <- list(query = query, limit = limit)
  if (!is.null(kind)) body$kind <- kind
  jpaddress_request(client, "POST", "/v1/normalize", body)
}

#' Read dataset status
#' @export
jpaddress_dataset <- function(client) jpaddress_request(client, "GET", "/v1/dataset")

#' Read service health
#' @export
jpaddress_health <- function(client) jpaddress_request(client, "GET", "/v1/health")

#' Read asynchronous batch status
#' @export
jpaddress_batch_status <- function(client, batch_id) jpaddress_request(client, "GET", paste0("/v1/batches/", batch_id))

#' Download an asynchronous batch result as UTF-8 CSV text
#' @export
jpaddress_batch_result <- function(client, batch_id) {
  request <- httr2::request(paste0(client$base_url, "/v1/batches/", batch_id, "/result"))
  httr2::resp_body_string(perform_request(client, request))
}

#' Start an explicit dataset refresh
#' @export
jpaddress_refresh <- function(client) jpaddress_request(client, "POST", "/v1/dataset/refresh", admin = TRUE)

#' Read an asynchronous dataset refresh status
#' @export
jpaddress_refresh_status <- function(client, refresh_id) jpaddress_request(client, "GET", paste0("/v1/dataset/refresh/", refresh_id))

#' Submit a data.frame or tibble as a CSV batch
#' @export
jpaddress_batch <- function(client, data, address_column = NULL, output_mode = "standard") {
  if (!is.data.frame(data)) stop("data must be a data.frame or tibble")
  csv <- paste(capture.output(utils::write.csv(data, row.names = FALSE, file = "", na = "")), collapse = "\n")
  body <- list(csv = csv, output_mode = output_mode)
  if (!is.null(address_column)) body$column_mapping <- list(address = address_column)
  jpaddress_request(client, "POST", "/v1/batches", body)
}
