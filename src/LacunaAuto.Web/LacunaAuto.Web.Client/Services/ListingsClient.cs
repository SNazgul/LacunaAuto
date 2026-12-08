using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using LacunaAuto.UI.Shared.Models;

namespace LacunaAuto.Web.Client.Services;

public sealed class ListingsClient(HttpClient httpClient)
{
    private const string _sortYearDesc = "year-desc";
    private const string _sortYearAsc = "year-asc";
    private const string _sortMileageAsc = "mileage-asc";
    private const string _sortMileageDesc = "mileage-desc";
    private const string _sortPriceAsc = "price-asc";
    private const string _sortPriceDesc = "price-desc";
    private const int _maximumPageSize = 24;

    private readonly HttpClient _httpClient = httpClient;
    private static readonly JsonSerializerOptions _jsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter(allowIntegerValues: false) }
    };

    public Task<IReadOnlyList<VehicleListingCardModel>> GetListingsAsync(CancellationToken cancellationToken)
    {
        return GetListingsAsync(make: null, sort: null, cancellationToken);
    }

    public Task<IReadOnlyList<VehicleListingCardModel>> GetListingsAsync(string? make, CancellationToken cancellationToken)
    {
        return GetListingsAsync(make, sort: null, cancellationToken);
    }

    public async Task<IReadOnlyList<VehicleListingCardModel>> GetListingsAsync(
        string? make,
        string? sort,
        CancellationToken cancellationToken)
    {
        var route = BuildListingsRoute(make, sort);

        return await _httpClient.GetFromJsonAsync<List<VehicleListingCardModel>>(
            route, _jsonOptions, cancellationToken)
            ?? throw new JsonException("The listings response was empty.");
    }

    public Task<PagedVehicleListingsModel> GetListingsPageAsync(
        string? make,
        string? model,
        string? sort,
        int page,
        int pageSize,
        CancellationToken cancellationToken)
    {
        return GetListingsPageAsync(make, model, sort, null, null, null, null, page, pageSize, null, null, cancellationToken);
    }

    public Task<PagedVehicleListingsModel> GetListingsPageAsync(
        string? make,
        string? model,
        string? sort,
        int? yearFrom,
        int? yearTo,
        string? fuelType,
        string? transmission,
        int page,
        int pageSize,
        int? mileageFrom,
        int? mileageTo,
        CancellationToken cancellationToken)
    {
        return GetListingsPageAsync(
            make, model, sort, yearFrom, yearTo, fuelType, transmission, page, pageSize,
            mileageFrom, mileageTo, location: null, cancellationToken);
    }

    public async Task<PagedVehicleListingsModel> GetListingsPageAsync(
        string? make,
        string? model,
        string? sort,
        int? yearFrom,
        int? yearTo,
        string? fuelType,
        string? transmission,
        int page,
        int pageSize,
        int? mileageFrom,
        int? mileageTo,
        string? location,
        CancellationToken cancellationToken)
    {
        return await GetListingsPageAsync(
            make, model, sort, yearFrom, yearTo, fuelType, transmission, page, pageSize,
            mileageFrom, mileageTo, location, query: null, cancellationToken);
    }

    public async Task<PagedVehicleListingsModel> GetListingsPageAsync(
        string? make,
        string? model,
        string? sort,
        int? yearFrom,
        int? yearTo,
        string? fuelType,
        string? transmission,
        int page,
        int pageSize,
        int? mileageFrom,
        int? mileageTo,
        string? location,
        string? query,
        CancellationToken cancellationToken)
    {
        return await GetListingsPageAsync(
            make, model, sort, yearFrom, yearTo, fuelType, transmission, page, pageSize,
            mileageFrom, mileageTo, location, query, bodyType: null, cancellationToken);
    }

    public async Task<PagedVehicleListingsModel> GetListingsPageAsync(
        string? make,
        string? model,
        string? sort,
        int? yearFrom,
        int? yearTo,
        string? fuelType,
        string? transmission,
        int page,
        int pageSize,
        int? mileageFrom,
        int? mileageTo,
        string? location,
        string? query,
        string? bodyType,
        CancellationToken cancellationToken)
    {
        return await GetListingsPageAsync(
            make, model, sort, yearFrom, yearTo, fuelType, transmission, page, pageSize,
            mileageFrom, mileageTo, location, query, bodyType,
            currency: null, priceFrom: null, priceTo: null, cancellationToken);
    }

    public async Task<PagedVehicleListingsModel> GetListingsPageAsync(
        string? make,
        string? model,
        string? sort,
        int? yearFrom,
        int? yearTo,
        string? fuelType,
        string? transmission,
        int page,
        int pageSize,
        int? mileageFrom,
        int? mileageTo,
        string? location,
        string? query,
        string? bodyType,
        string? currency,
        decimal? priceFrom,
        decimal? priceTo,
        CancellationToken cancellationToken)
    {
        ValidatePagination(page, pageSize);
        ValidateMileageBound(mileageFrom, nameof(mileageFrom));
        ValidateMileageBound(mileageTo, nameof(mileageTo));
        ValidatePriceBound(priceFrom, nameof(priceFrom));
        ValidatePriceBound(priceTo, nameof(priceTo));
        var route = BuildListingsPageRoute(make, model, sort, yearFrom, yearTo, fuelType, transmission, bodyType, page, pageSize, mileageFrom, mileageTo, location, query, currency, priceFrom, priceTo);
        return await _httpClient.GetFromJsonAsync<PagedVehicleListingsModel>(route, _jsonOptions, cancellationToken)
            ?? throw new JsonException("The paged listings response was empty.");
    }

    public async Task<IReadOnlyList<string>> GetListingMakesAsync(CancellationToken cancellationToken)
    {
        var makes = await _httpClient.GetFromJsonAsync<List<string>>("api/listings/makes", _jsonOptions, cancellationToken)
            ?? throw new JsonException("The listing makes response was empty.");

        var distinctMakes = new List<string>(makes.Count);
        var seenMakes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var make in makes)
        {
            if (seenMakes.Add(make))
            {
                distinctMakes.Add(make);
            }
        }

        distinctMakes.Sort(StringComparer.OrdinalIgnoreCase);
        return distinctMakes;
    }

    public async Task<IReadOnlyList<string>> GetListingModelsAsync(string make, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(make))
        {
            throw new ArgumentException("Make is required when requesting models.", nameof(make));
        }

        var normalizedMake = make.Trim();
        var models = await _httpClient.GetFromJsonAsync<List<string>>(
            $"api/listings/models?make={Uri.EscapeDataString(normalizedMake)}",
            _jsonOptions,
            cancellationToken)
            ?? throw new JsonException("The listing models response was empty.");

        var distinctModels = new List<string>(models.Count);
        var seenModels = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var model in models)
        {
            if (seenModels.Add(model))
            {
                distinctModels.Add(model);
            }
        }

        distinctModels.Sort(StringComparer.OrdinalIgnoreCase);
        return distinctModels;
    }

    public async Task<IReadOnlyList<string>> GetListingLocationsAsync(CancellationToken cancellationToken)
    {
        var locations = await _httpClient.GetFromJsonAsync<List<string>>("api/listings/locations", _jsonOptions, cancellationToken)
            ?? throw new JsonException("The listing locations response was empty.");

        var distinctLocations = new List<string>(locations.Count);
        var seenLocations = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var location in locations)
        {
            if (string.IsNullOrWhiteSpace(location))
            {
                continue;
            }

            if (seenLocations.Add(location))
            {
                distinctLocations.Add(location);
            }
        }

        distinctLocations.Sort(StringComparer.OrdinalIgnoreCase);
        return distinctLocations;
    }

    // Currency options describe the published catalog rather than the active page filters, and a
    // code stays exactly as the listing stores it because the price always remains in that currency.
    public async Task<IReadOnlyList<string>> GetListingCurrenciesAsync(CancellationToken cancellationToken)
    {
        var currencies = await _httpClient.GetFromJsonAsync<List<string>>("api/listings/currencies", _jsonOptions, cancellationToken)
            ?? throw new JsonException("The listing currencies response was empty.");

        var distinctCurrencies = new List<string>(currencies.Count);
        var seenCurrencies = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var currency in currencies)
        {
            if (string.IsNullOrWhiteSpace(currency))
            {
                continue;
            }

            if (seenCurrencies.Add(currency))
            {
                distinctCurrencies.Add(currency);
            }
        }

        distinctCurrencies.Sort(StringComparer.OrdinalIgnoreCase);
        return distinctCurrencies;
    }

    // The details route is the only route that carries the ordered photos; the card routes stay exactly
    // as they were and keep receiving the cover as their single imageUrl.
    public async Task<VehicleListingDetailsModel?> GetListingAsync(int id, CancellationToken cancellationToken)
    {
        using var response = await _httpClient.GetAsync($"api/listings/{id}", cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
        {
            return null;
        }

        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<VehicleListingDetailsModel>(_jsonOptions, cancellationToken)
            ?? throw new JsonException("The listing response was empty.");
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
        string? make,
        string? model,
        string? sort,
        int? yearFrom,
        int? yearTo,
        string? fuelType,
        string? transmission,
        string? bodyType,
        int page,
        int pageSize,
        int? mileageFrom,
        int? mileageTo,
        string? location,
        string? query,
        string? currency,
        decimal? priceFrom,
        decimal? priceTo)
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

        if (yearFrom is not null)
        {
            queryValues.Add($"yearFrom={yearFrom.Value}");
        }

        if (yearTo is not null)
        {
            queryValues.Add($"yearTo={yearTo.Value}");
        }

        var normalizedSort = NormalizePagedSort(sort);
        if (normalizedSort is not null)
        {
            queryValues.Add($"sort={Uri.EscapeDataString(normalizedSort)}");
        }

        if (!string.IsNullOrWhiteSpace(fuelType))
        {
            queryValues.Add($"fuelType={Uri.EscapeDataString(fuelType.Trim())}");
        }

        if (!string.IsNullOrWhiteSpace(transmission))
        {
            queryValues.Add($"transmission={Uri.EscapeDataString(transmission.Trim())}");
        }

        // Body type is an enum filter like fuel and transmission: the value travels unchanged so
        // the API keeps one validation point and its 400 ProblemDetails reaches the caller.
        if (!string.IsNullOrWhiteSpace(bodyType))
        {
            queryValues.Add($"bodyType={Uri.EscapeDataString(bodyType.Trim())}");
        }

        queryValues.Add($"page={page}");
        queryValues.Add($"pageSize={pageSize}");

        if (mileageFrom is not null)
        {
            queryValues.Add($"mileageFrom={mileageFrom.Value}");
        }

        if (mileageTo is not null)
        {
            queryValues.Add($"mileageTo={mileageTo.Value}");
        }

        if (!string.IsNullOrWhiteSpace(location))
        {
            queryValues.Add($"location={Uri.EscapeDataString(location.Trim())}");
        }

        if (!string.IsNullOrWhiteSpace(query))
        {
            queryValues.Add($"q={Uri.EscapeDataString(query.Trim())}");
        }

        // The currency code is a source value: it is trimmed and encoded, never case-folded, and
        // an applied amount is formatted with invariant separators so the API reads the same number.
        if (!string.IsNullOrWhiteSpace(currency))
        {
            queryValues.Add($"currency={Uri.EscapeDataString(currency.Trim())}");
        }

        var normalizedPriceFrom = FormatPriceBound(priceFrom);
        if (normalizedPriceFrom is not null)
        {
            queryValues.Add($"priceFrom={Uri.EscapeDataString(normalizedPriceFrom)}");
        }

        var normalizedPriceTo = FormatPriceBound(priceTo);
        if (normalizedPriceTo is not null)
        {
            queryValues.Add($"priceTo={Uri.EscapeDataString(normalizedPriceTo)}");
        }

        return $"api/listings/page?{string.Join("&", queryValues)}";
    }

    private static void ValidatePagination(int page, int pageSize)
    {
        if (page < 1)
        {
            throw new ArgumentOutOfRangeException(nameof(page), page, "Page must be greater than or equal to 1.");
        }

        if (pageSize < 1 || pageSize > _maximumPageSize)
        {
            throw new ArgumentOutOfRangeException(nameof(pageSize), pageSize, $"Page size must be between 1 and {_maximumPageSize}.");
        }
    }

    private static void ValidateMileageBound(int? mileage, string parameterName)
    {
        if (mileage is < 0)
        {
            throw new ArgumentOutOfRangeException(parameterName, mileage, "Mileage bounds must be greater than or equal to 0.");
        }
    }

    // A price bound is an amount in the applied source currency. Invariant formatting keeps the
    // applied value exact on the wire whatever the browser culture is, so the API reads the number
    // the screen actually showed.
    private static void ValidatePriceBound(decimal? price, string parameterName)
    {
        if (price is < 0)
        {
            throw new ArgumentOutOfRangeException(parameterName, price, "Price bounds must be greater than or equal to 0.");
        }
    }

    private static string? FormatPriceBound(decimal? price)
    {
        return price is null ? null : price.Value.ToString(CultureInfo.InvariantCulture);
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

    // Mileage and price ordering exist only on the paged route, so the Home route keeps its
    // year-only normalization and an unsupported value is left out of the request. A price sort
    // travels on its own name, exactly like a price bound: the API stays the only validation point,
    // so a price ordering that names no currency is answered by its 400 ProblemDetails.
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
}
