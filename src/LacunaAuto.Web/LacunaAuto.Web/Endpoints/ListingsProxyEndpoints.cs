using System.Diagnostics;
using System.Net;

namespace LacunaAuto.Web.Endpoints;

public static class ListingsProxyEndpoints
{
    private const string _sortYearDesc = "year-desc";
    private const string _sortYearAsc = "year-asc";
    private const string _sortMileageAsc = "mileage-asc";
    private const string _sortMileageDesc = "mileage-desc";
    private const string _sortPriceAsc = "price-asc";
    private const string _sortPriceDesc = "price-desc";

    public static IEndpointRouteBuilder MapListingsProxyEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet("/api/listings", (string? make, string? sort, IHttpClientFactory clients, HttpContext context, ILoggerFactory logs) =>
            ForwardAsync(BuildListingsRoute(make, sort), "api/listings", clients, context, logs, allowBadRequestPassthrough: false));
        endpoints.MapGet("/api/listings/page", (string? q, string? make, string? model, string? yearFrom, string? yearTo, string? sort, string? fuelType, string? transmission, string? bodyType, string? location, string? page, string? pageSize, string? mileageFrom, string? mileageTo, string? currency, string? priceFrom, string? priceTo, IHttpClientFactory clients, HttpContext context, ILoggerFactory logs) =>
            ForwardAsync(BuildListingsPageRoute(q, make, model, yearFrom, yearTo, sort, fuelType, transmission, bodyType, location, page, pageSize, mileageFrom, mileageTo, currency, priceFrom, priceTo), "api/listings/page", clients, context, logs, allowBadRequestPassthrough: true));
        endpoints.MapGet("/api/listings/makes", (IHttpClientFactory clients, HttpContext context, ILoggerFactory logs) =>
            ForwardAsync("api/listings/makes", "api/listings/makes", clients, context, logs, allowBadRequestPassthrough: false));
        endpoints.MapGet("/api/listings/models", (string? make, IHttpClientFactory clients, HttpContext context, ILoggerFactory logs) =>
            ForwardAsync(BuildListingsModelsRoute(make), "api/listings/models", clients, context, logs, allowBadRequestPassthrough: true));
        endpoints.MapGet("/api/listings/locations", (IHttpClientFactory clients, HttpContext context, ILoggerFactory logs) =>
            ForwardAsync("api/listings/locations", "api/listings/locations", clients, context, logs, allowBadRequestPassthrough: false));
        endpoints.MapGet("/api/listings/currencies", (IHttpClientFactory clients, HttpContext context, ILoggerFactory logs) =>
            ForwardAsync("api/listings/currencies", "api/listings/currencies", clients, context, logs, allowBadRequestPassthrough: false));
        endpoints.MapGet("/api/listings/{id:int}", (int id, IHttpClientFactory clients, HttpContext context, ILoggerFactory logs) =>
            ForwardAsync($"api/listings/{id}", $"api/listings/{id}", clients, context, logs, allowBadRequestPassthrough: false));
        return endpoints;
    }

    private static async Task<IResult> ForwardAsync(
        string route,
        string routeForLogs,
        IHttpClientFactory clients,
        HttpContext context,
        ILoggerFactory logs,
        bool allowBadRequestPassthrough)
    {
        var logger = logs.CreateLogger("ListingsApi");
        try
        {
            using var response = await clients.CreateClient("ListingsApi")
                .GetAsync(route, context.RequestAborted);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                // Write a body so the Web host does not re-execute its HTML 404 page.
                return Results.Json(new { title = "Listing not found", status = 404 },
                    contentType: "application/problem+json", statusCode: 404);
            }

            if (response.IsSuccessStatusCode ||
                allowBadRequestPassthrough && response.StatusCode == HttpStatusCode.BadRequest)
            {
                return await ForwardContentAsync(response, context);
            }

            logger.LogWarning("Listings API returned {StatusCode} for {RequestPath}. TraceId {TraceId}, SpanId {SpanId}",
                (int)response.StatusCode, routeForLogs, Activity.Current?.TraceId, Activity.Current?.SpanId);
        }
        catch (Exception exception) when (exception is HttpRequestException ||
            exception is OperationCanceledException && !context.RequestAborted.IsCancellationRequested)
        {
            logger.LogWarning("Listings API unavailable for {RequestPath}. ExceptionType {ExceptionType}. TraceId {TraceId}, SpanId {SpanId}",
                routeForLogs, exception.GetType().Name, Activity.Current?.TraceId, Activity.Current?.SpanId);
        }

        return Results.Problem(statusCode: StatusCodes.Status502BadGateway, title: "Listings are temporarily unavailable.",
            extensions: new Dictionary<string, object?> { ["traceId"] = context.TraceIdentifier });
    }

    private static async Task<IResult> ForwardContentAsync(HttpResponseMessage response, HttpContext context)
    {
        var content = await response.Content.ReadAsByteArrayAsync(context.RequestAborted);
        return new ProxiedContentResult(
            content,
            (int)response.StatusCode,
            response.Content.Headers.ContentType?.ToString() ?? "application/json");
    }

    private static string BuildListingsRoute(string? make, string? sort)
    {
        var queryValues = new List<string>(2);
        if (!string.IsNullOrWhiteSpace(make))
        {
            queryValues.Add($"make={Uri.EscapeDataString(make.Trim())}");
        }

        var normalizedSort = NormalizeSort(sort);
        if (normalizedSort is not null)
        {
            queryValues.Add($"sort={Uri.EscapeDataString(normalizedSort)}");
        }

        return queryValues.Count == 0
            ? "api/listings"
            : $"api/listings?{string.Join("&", queryValues)}";
    }

    private static string BuildListingsPageRoute(
        string? query,
        string? make,
        string? model,
        string? yearFrom,
        string? yearTo,
        string? sort,
        string? fuelType,
        string? transmission,
        string? bodyType,
        string? location,
        string? page,
        string? pageSize,
        string? mileageFrom,
        string? mileageTo,
        string? currency,
        string? priceFrom,
        string? priceTo)
    {
        var queryValues = new List<string>(17);
        if (!string.IsNullOrWhiteSpace(make))
        {
            queryValues.Add($"make={Uri.EscapeDataString(make.Trim())}");
        }

        if (!string.IsNullOrWhiteSpace(model))
        {
            queryValues.Add($"model={Uri.EscapeDataString(model.Trim())}");
        }

        AppendRawQueryValue(queryValues, "yearFrom", yearFrom);
        AppendRawQueryValue(queryValues, "yearTo", yearTo);

        var normalizedSort = NormalizePagedSort(sort);
        if (normalizedSort is not null)
        {
            queryValues.Add($"sort={Uri.EscapeDataString(normalizedSort)}");
        }

        AppendRawQueryValue(queryValues, "fuelType", fuelType);
        AppendRawQueryValue(queryValues, "transmission", transmission);
        AppendRawQueryValue(queryValues, "bodyType", bodyType);
        AppendRawQueryValue(queryValues, "page", page);
        AppendRawQueryValue(queryValues, "pageSize", pageSize);
        AppendRawQueryValue(queryValues, "mileageFrom", mileageFrom);
        AppendRawQueryValue(queryValues, "mileageTo", mileageTo);
        AppendRawQueryValue(queryValues, "location", location);
        AppendRawQueryValue(queryValues, "q", query);

        // Currency and price bounds are forwarded raw, so the API keeps the only validation point
        // and its 400 ProblemDetails reaches the caller unchanged.
        AppendRawQueryValue(queryValues, "currency", currency);
        AppendRawQueryValue(queryValues, "priceFrom", priceFrom);
        AppendRawQueryValue(queryValues, "priceTo", priceTo);

        return queryValues.Count == 0
            ? "api/listings/page"
            : $"api/listings/page?{string.Join("&", queryValues)}";
    }

    private static string BuildListingsModelsRoute(string? make)
    {
        var queryValues = new List<string>(1);
        AppendRawQueryValue(queryValues, "make", make);
        return queryValues.Count == 0
            ? "api/listings/models"
            : $"api/listings/models?{string.Join("&", queryValues)}";
    }

    private static void AppendRawQueryValue(List<string> queryValues, string queryName, string? queryValue)
    {
        if (string.IsNullOrWhiteSpace(queryValue))
        {
            return;
        }

        queryValues.Add($"{queryName}={Uri.EscapeDataString(queryValue.Trim())}");
    }

    private static string? NormalizeSort(string? sort)
    {
        if (string.IsNullOrWhiteSpace(sort))
        {
            return null;
        }

        var normalizedSort = sort.Trim();
        return normalizedSort is _sortYearDesc or _sortYearAsc ? normalizedSort : null;
    }

    // Only the paged route offers mileage and price ordering, so the unpaged Home route keeps its
    // own year-only normalization and an unsupported value is simply not forwarded. A price sort is
    // forwarded on its own: the API stays the only validation point, so a price sort that names no
    // currency reaches it and its 400 ProblemDetails comes back unchanged.
    private static string? NormalizePagedSort(string? sort)
    {
        if (string.IsNullOrWhiteSpace(sort))
        {
            return null;
        }

        var normalizedSort = sort.Trim();
        return normalizedSort is _sortYearDesc or _sortYearAsc or _sortMileageAsc or _sortMileageDesc
            or _sortPriceAsc or _sortPriceDesc
            ? normalizedSort
            : null;
    }

    private sealed class ProxiedContentResult(byte[] payload, int statusCode, string contentType) : IResult
    {
        private readonly byte[] _payload = payload;
        private readonly int _statusCode = statusCode;
        private readonly string _contentType = contentType;

        public async Task ExecuteAsync(HttpContext httpContext)
        {
            httpContext.Response.StatusCode = _statusCode;
            httpContext.Response.ContentType = _contentType;
            await httpContext.Response.Body.WriteAsync(_payload, httpContext.RequestAborted);
        }
    }
}
