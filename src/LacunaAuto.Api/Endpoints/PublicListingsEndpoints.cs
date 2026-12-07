using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using LacunaAuto.Api.Contracts.Listings;
using LacunaAuto.Core.Listings;
using LacunaAuto.Data.Persistence;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.EntityFrameworkCore;

namespace LacunaAuto.Api.Endpoints;

public static class PublicListingsEndpoints
{
    private const string _sortYearDesc = "year-desc";
    private const string _sortYearAsc = "year-asc";
    private const string _sortMileageAsc = "mileage-asc";
    private const string _sortMileageDesc = "mileage-desc";
    private const string _sortPriceAsc = "price-asc";
    private const string _sortPriceDesc = "price-desc";
    private const string _mileageRangeProblemTitle = "Invalid mileage range parameters.";
    private const string _priceRangeProblemTitle = "Invalid price range parameters.";
    private const int _defaultPage = 1;
    private const int _defaultPageSize = 8;
    private const int _maxPageSize = 24;
    private const int _minModelYear = 1886;
    private const int _maxModelYear = 9999;

    // The persisted price column is numeric(12,2), so an accepted bound has the same shape:
    // a non-negative amount with at most two fractional digits and at most ten whole digits.
    private const decimal _minPriceAmount = 0m;
    private const decimal _maxPriceAmount = 9999999999.99m;
    private const int _maxPriceFractionalDigits = 2;
    private const int _currencyCodeLength = 3;
    private const NumberStyles _priceNumberStyles =
        NumberStyles.AllowLeadingWhite | NumberStyles.AllowTrailingWhite |
        NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint;

    public static IEndpointRouteBuilder MapPublicListingsEndpoints(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGet(
                "/api/listings",
                async (string? make, string? sort, LacunaAutoDbContext dbContext, CancellationToken cancellationToken) =>
                {
                    var normalizedMake = NormalizeOptionalText(make);
                    var normalizedSort = NormalizeSort(sort);

                    var publishedListingsQuery = CreatePublishedListingsQuery(dbContext, normalizedMake, normalizedModel: null);
                    var orderedListingsQuery = ApplySort(publishedListingsQuery, normalizedSort);

                    var publishedListings = await SelectPublicListingProjection(orderedListingsQuery)
                        .ToListAsync(cancellationToken);

                    var response = publishedListings
                        .Select(MapPublicListingCard)
                        .ToList();

                    return TypedResults.Ok(response);
                })
            .AllowAnonymous()
            .WithName("GetListings")
            .WithSummary("Gets published listings for public browsing.")
            .WithDescription("Returns listing card data for published listings. Optional `make` applies an exact case-insensitive match. Optional `sort` supports `year-desc` and `year-asc`; default ordering uses listing ID ascending.")
            .Produces<List<PublicListingCardDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status500InternalServerError);

        endpoints.MapGet("/api/listings/page", GetListingsPageAsync)
            .AllowAnonymous()
            .WithName("GetListingsPage")
            .WithSummary("Gets one published listings page for public browsing.")
            .WithDescription("Returns paged published listings. Applies optional make, model, inclusive year and mileage bounds, fuel type, transmission, body type, exact case-insensitive location filters, an optional source currency together with inclusive price bounds compared only within that currency, and an optional free-text keyword that must appear as a case-insensitive literal substring in make, model, trim/variant, or location, before counting and paging. Optional `sort` supports `year-desc`, `year-asc`, `mileage-asc`, `mileage-desc`, `price-asc`, and `price-desc`; every direction uses listing ID ascending as the tie-breaker and runs after filtering and before paging. `price-asc` and `price-desc` order the listings' own stored amounts and require `currency`, because amounts are never compared or ordered across currencies.")
            .Produces<PublicListingsPageDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status500InternalServerError);

        endpoints.MapGet(
                "/api/listings/makes",
                async (LacunaAutoDbContext dbContext, CancellationToken cancellationToken) =>
                {
                    var publishedMakes = await dbContext.Listings
                        .AsNoTracking()
                        .Where(listing => listing.IsPublished)
                        .Select(listing => listing.Make)
                        .Distinct()
                        .OrderBy(make => make)
                        .ToListAsync(cancellationToken);

                    var visibleMakes = new List<string>(publishedMakes.Count);
                    var seenMakes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    foreach (var publishedMake in publishedMakes)
                    {
                        if (seenMakes.Add(publishedMake))
                        {
                            visibleMakes.Add(publishedMake);
                        }
                    }

                    return TypedResults.Ok(visibleMakes);
                })
            .AllowAnonymous()
            .WithName("GetListingMakes")
            .WithSummary("Gets published listing makes for public browsing.")
            .WithDescription("Returns case-insensitive distinct make options from all published listings.")
            .Produces<List<string>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status500InternalServerError);

        endpoints.MapGet("/api/listings/models", GetListingModelsAsync)
            .AllowAnonymous()
            .WithName("GetListingModels")
            .WithSummary("Gets published listing models for one make.")
            .WithDescription("Returns case-insensitive distinct model options from published listings for the selected make.")
            .Produces<List<string>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status500InternalServerError);

        endpoints.MapGet("/api/listings/locations", GetListingLocationsAsync)
            .AllowAnonymous()
            .WithName("GetListingLocations")
            .WithSummary("Gets published listing locations for public browsing.")
            .WithDescription("Returns trimmed, case-insensitive distinct non-blank location labels from all published listings. Applies no page filters.")
            .Produces<List<string>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status500InternalServerError);

        endpoints.MapGet("/api/listings/currencies", GetListingCurrenciesAsync)
            .AllowAnonymous()
            .WithName("GetListingCurrencies")
            .WithSummary("Gets the currencies used by published listings.")
            .WithDescription("Returns sorted, uppercase, case-insensitive distinct non-blank original currency codes from all published listings. Applies no page filters.")
            .Produces<List<string>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status500InternalServerError);

        endpoints.MapGet("/api/listings/{id:int}", GetListingAsync)
            .AllowAnonymous()
            .WithName("GetListing")
            .WithSummary("Gets a published listing by ID.")
            .WithDescription("Returns the fields used by the current details screen. Unpublished and missing listings return 404.")
            .ProducesProblem(StatusCodes.Status500InternalServerError);

        return endpoints;
    }

    private static async Task<Results<Ok<PublicListingCardDto>, NotFound>> GetListingAsync(
        int id, LacunaAutoDbContext dbContext, CancellationToken cancellationToken)
    {
        var listing = await SelectPublicListingProjection(
                dbContext.Listings.AsNoTracking()
                    .Where(listing => listing.IsPublished && listing.Id == id))
            .SingleOrDefaultAsync(cancellationToken);

        return listing is null ? TypedResults.NotFound() : TypedResults.Ok(MapPublicListingCard(listing));
    }

    private static async Task<IResult> GetListingModelsAsync(
        string? make,
        HttpContext context,
        LacunaAutoDbContext dbContext,
        CancellationToken cancellationToken)
    {
        var normalizedMake = NormalizeOptionalText(make);
        if (normalizedMake is null)
        {
            return CreateInvalidFilterProblem(
                context,
                "Invalid model options filter.",
                "Query parameter 'make' is required.");
        }

        var publishedModels = await CreatePublishedListingsQuery(dbContext, normalizedMake, normalizedModel: null)
            .Select(listing => listing.Model)
            .Distinct()
            .OrderBy(model => model)
            .ToListAsync(cancellationToken);

        var visibleModels = new List<string>(publishedModels.Count);
        var seenModels = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var publishedModel in publishedModels)
        {
            if (seenModels.Add(publishedModel))
            {
                visibleModels.Add(publishedModel);
            }
        }

        return TypedResults.Ok(visibleModels);
    }

    private static async Task<IResult> GetListingLocationsAsync(
        LacunaAutoDbContext dbContext,
        CancellationToken cancellationToken)
    {
        // Listing ID order keeps the deduplicated label stable across providers:
        // the first published listing that introduces a location label wins.
        var publishedLocations = await dbContext.Listings
            .AsNoTracking()
            .Where(listing => listing.IsPublished && listing.Location != null)
            .OrderBy(listing => listing.Id)
            .Select(listing => listing.Location)
            .ToListAsync(cancellationToken);

        var visibleLocations = new List<string>(publishedLocations.Count);
        var seenLocations = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var publishedLocation in publishedLocations)
        {
            if (publishedLocation is null || string.IsNullOrWhiteSpace(publishedLocation))
            {
                continue;
            }

            var trimmedLocation = publishedLocation.Trim();
            if (seenLocations.Add(trimmedLocation))
            {
                visibleLocations.Add(trimmedLocation);
            }
        }

        visibleLocations.Sort(StringComparer.OrdinalIgnoreCase);

        return TypedResults.Ok(visibleLocations);
    }

    // Currency options describe the published catalog, not the current page filters, so the
    // selector offers every published currency even while another filter narrows the results.
    // Normalize code casing for stable selector choices when stored casing differs.
    private static async Task<IResult> GetListingCurrenciesAsync(
        LacunaAutoDbContext dbContext,
        CancellationToken cancellationToken)
    {
        var publishedCurrencies = await dbContext.Listings
            .AsNoTracking()
            .Where(listing => listing.IsPublished)
            .OrderBy(listing => listing.Id)
            .Select(listing => listing.OriginalCurrencyCode)
            .ToListAsync(cancellationToken);

        var visibleCurrencies = new List<string>(publishedCurrencies.Count);
        var seenCurrencies = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var publishedCurrency in publishedCurrencies)
        {
            if (string.IsNullOrWhiteSpace(publishedCurrency))
            {
                continue;
            }

            var trimmedCurrency = publishedCurrency.Trim().ToUpperInvariant();
            if (seenCurrencies.Add(trimmedCurrency))
            {
                visibleCurrencies.Add(trimmedCurrency);
            }
        }

        visibleCurrencies.Sort(StringComparer.OrdinalIgnoreCase);

        return TypedResults.Ok(visibleCurrencies);
    }

    private static async Task<IResult> GetListingsPageAsync(
        string? q,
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
        string? priceTo,
        HttpContext context,
        LacunaAutoDbContext dbContext,
        ILoggerFactory loggerFactory,
        CancellationToken cancellationToken)
    {
        if (!TryParsePagination(page, pageSize, out var normalizedPage, out var normalizedPageSize, out var parseError))
        {
            return CreateInvalidPaginationProblem(context, parseError);
        }

        var normalizedMake = NormalizeOptionalText(make);
        var normalizedModel = NormalizeOptionalText(model);
        if (normalizedModel is not null && normalizedMake is null)
        {
            return CreateInvalidFilterProblem(
                context,
                "Invalid listings filters.",
                "Query parameter 'make' is required when 'model' is provided.");
        }

        if (!TryParseYearBounds(yearFrom, yearTo, out var normalizedYearFrom, out var normalizedYearTo, out var yearParseError))
        {
            return CreateInvalidFilterProblem(context, "Invalid listings filters.", yearParseError);
        }

        if (!TryParseOptionalEnum(fuelType, out FuelType? normalizedFuelType))
        {
            return CreateInvalidFilterProblem(context, "Invalid listings filters.", "Query parameter 'fuelType' is unsupported.");
        }

        if (!TryParseOptionalEnum(transmission, out TransmissionType? normalizedTransmission))
        {
            return CreateInvalidFilterProblem(context, "Invalid listings filters.", "Query parameter 'transmission' is unsupported.");
        }

        if (!TryParseOptionalEnum(bodyType, out BodyType? normalizedBodyType))
        {
            return CreateInvalidFilterProblem(context, "Invalid listings filters.", "Query parameter 'bodyType' is unsupported.");
        }

        if (!TryParseMileageBound(mileageFrom, "mileageFrom", out var normalizedMileageFrom, out var mileageParseError) ||
            !TryParseMileageBound(mileageTo, "mileageTo", out var normalizedMileageTo, out mileageParseError))
        {
            return CreateInvalidFilterProblem(context, _mileageRangeProblemTitle, mileageParseError);
        }

        if (normalizedMileageFrom is not null &&
            normalizedMileageTo is not null &&
            normalizedMileageFrom > normalizedMileageTo)
        {
            return CreateInvalidFilterProblem(
                context,
                _mileageRangeProblemTitle,
                "Query parameter 'mileageFrom' must be less than or equal to 'mileageTo'.");
        }

        if (!TryParseCurrencyCode(currency, out var normalizedCurrency, out var currencyParseError))
        {
            return CreateInvalidFilterProblem(context, "Invalid listings filters.", currencyParseError);
        }

        if (!TryParsePriceBound(priceFrom, "priceFrom", out var normalizedPriceFrom, out var priceParseError) ||
            !TryParsePriceBound(priceTo, "priceTo", out var normalizedPriceTo, out priceParseError))
        {
            return CreateInvalidFilterProblem(context, _priceRangeProblemTitle, priceParseError);
        }

        // A price amount is only comparable inside one currency, so a bound never travels without
        // the source currency it belongs to.
        if (normalizedCurrency is null && (normalizedPriceFrom is not null || normalizedPriceTo is not null))
        {
            return CreateInvalidFilterProblem(
                context,
                "Invalid listings filters.",
                "Query parameter 'currency' is required when 'priceFrom' or 'priceTo' is provided.");
        }

        if (normalizedPriceFrom is not null &&
            normalizedPriceTo is not null &&
            normalizedPriceFrom > normalizedPriceTo)
        {
            return CreateInvalidFilterProblem(
                context,
                _priceRangeProblemTitle,
                "Query parameter 'priceFrom' must be less than or equal to 'priceTo'.");
        }

        var normalizedSort = NormalizePagedSort(sort);

        // A price ordering ranks the listings' own stored amounts, and amounts in different
        // currencies are never comparable, so it is only a valid request inside one source currency.
        if (normalizedSort is _sortPriceAsc or _sortPriceDesc && normalizedCurrency is null)
        {
            return CreateInvalidFilterProblem(
                context,
                "Invalid listings filters.",
                "Query parameter 'currency' is required when 'sort' requests price ordering.");
        }

        var normalizedLocation = NormalizeOptionalText(location);
        var normalizedKeyword = NormalizeOptionalText(q);

        var filteredListingsQuery = ApplyYearBounds(
            CreatePublishedListingsQuery(
                dbContext,
                normalizedMake,
                normalizedModel,
                normalizedMileageFrom,
                normalizedMileageTo,
                normalizedLocation),
            normalizedYearFrom,
            normalizedYearTo);
        if (normalizedFuelType.HasValue)
        {
            filteredListingsQuery = filteredListingsQuery.Where(listing => listing.FuelType == normalizedFuelType.Value);
        }

        if (normalizedTransmission.HasValue)
        {
            filteredListingsQuery = filteredListingsQuery.Where(listing => listing.Transmission == normalizedTransmission.Value);
        }

        if (normalizedBodyType.HasValue)
        {
            filteredListingsQuery = filteredListingsQuery.Where(listing => listing.BodyType == normalizedBodyType.Value);
        }

        // The price bounds compare only listings whose own currency is the requested source
        // currency, so equal amounts in different currencies are never treated as equal prices.
        if (normalizedCurrency is not null)
        {
            filteredListingsQuery = ApplyCurrencyPriceBounds(
                ApplyCurrencyFilter(filteredListingsQuery, dbContext, normalizedCurrency),
                normalizedPriceFrom,
                normalizedPriceTo);
        }

        if (normalizedKeyword is not null)
        {
            filteredListingsQuery = ApplyKeywordFilter(filteredListingsQuery, dbContext, normalizedKeyword);
        }

        var totalCount = await filteredListingsQuery.CountAsync(cancellationToken);
        var totalPages = totalCount == 0
            ? 0
            : (int)Math.Ceiling(totalCount / (double)normalizedPageSize);

        if (normalizedKeyword is not null)
        {
            // The raw free-text query is never logged; the hash plus its length is enough to
            // correlate a search with the Serilog request event for the same trace.
            loggerFactory.CreateLogger(nameof(PublicListingsEndpoints))
                .LogInformation(
                    "Searched published listings for SearchQueryHash {SearchQueryHash} ({SearchQueryLength} characters); matched {MatchedListingCount} listings on page {PageNumber} of {TotalPages}.",
                    BuildSearchQueryHash(normalizedKeyword),
                    normalizedKeyword.Length,
                    totalCount,
                    normalizedPage,
                    totalPages);
        }

        if (totalCount == 0 || normalizedPage > totalPages)
        {
            return TypedResults.Ok(
                new PublicListingsPageDto
                {
                    Items = [],
                    Page = normalizedPage,
                    PageSize = normalizedPageSize,
                    TotalCount = totalCount,
                    TotalPages = totalPages
                });
        }

        var offset = (int)(((long)normalizedPage - 1L) * normalizedPageSize);
        var pageItems = await SelectPublicListingProjection(
                ApplySort(filteredListingsQuery, normalizedSort)
                    .Skip(offset)
                    .Take(normalizedPageSize))
            .ToListAsync(cancellationToken);

        return TypedResults.Ok(
            new PublicListingsPageDto
            {
                Items = pageItems.Select(MapPublicListingCard).ToList(),
                Page = normalizedPage,
                PageSize = normalizedPageSize,
                TotalCount = totalCount,
                TotalPages = totalPages
            });
    }

    private static IQueryable<VehicleListing> CreatePublishedListingsQuery(
        LacunaAutoDbContext dbContext,
        string? normalizedMake,
        string? normalizedModel,
        int? normalizedMileageFrom = null,
        int? normalizedMileageTo = null,
        string? normalizedLocation = null)
    {
        var publishedListingsQuery = dbContext.Listings
            .AsNoTracking()
            .Where(listing => listing.IsPublished);

        if (normalizedMake is not null)
        {
            publishedListingsQuery = ApplyMakeFilter(publishedListingsQuery, dbContext, normalizedMake);
        }

        if (normalizedModel is not null)
        {
            publishedListingsQuery = ApplyModelFilter(publishedListingsQuery, dbContext, normalizedModel);
        }

        if (normalizedMileageFrom is not null)
        {
            publishedListingsQuery = publishedListingsQuery
                .Where(listing => listing.Mileage >= normalizedMileageFrom.Value);
        }

        if (normalizedMileageTo is not null)
        {
            publishedListingsQuery = publishedListingsQuery
                .Where(listing => listing.Mileage <= normalizedMileageTo.Value);
        }

        if (normalizedLocation is not null)
        {
            publishedListingsQuery = ApplyLocationFilter(publishedListingsQuery, dbContext, normalizedLocation);
        }

        return publishedListingsQuery;
    }

    private static IQueryable<VehicleListing> ApplyMakeFilter(
        IQueryable<VehicleListing> listings,
        LacunaAutoDbContext dbContext,
        string make)
    {
        if (dbContext.Database.IsNpgsql())
        {
            var escapedMake = EscapeLikePattern(make);
            return listings.Where(listing => EF.Functions.ILike(listing.Make, escapedMake, "\\"));
        }

        return listings.Where(listing => string.Equals(listing.Make, make, StringComparison.InvariantCultureIgnoreCase));
    }

    private static IQueryable<VehicleListing> ApplyModelFilter(
        IQueryable<VehicleListing> listings,
        LacunaAutoDbContext dbContext,
        string model)
    {
        if (dbContext.Database.IsNpgsql())
        {
            var escapedModel = EscapeLikePattern(model);
            return listings.Where(listing => EF.Functions.ILike(listing.Model, escapedModel, "\\"));
        }

        return listings.Where(listing => string.Equals(listing.Model, model, StringComparison.InvariantCultureIgnoreCase));
    }

    private static IQueryable<VehicleListing> ApplyLocationFilter(
        IQueryable<VehicleListing> listings,
        LacunaAutoDbContext dbContext,
        string location)
    {
        if (dbContext.Database.IsNpgsql())
        {
            var escapedLocation = EscapeLikePattern(location);
            return listings.Where(
                listing => listing.Location != null &&
                    EF.Functions.ILike(listing.Location.Trim(), escapedLocation, "\\"));
        }

        return listings.Where(
            listing => listing.Location != null &&
                string.Equals(listing.Location.Trim(), location, StringComparison.InvariantCultureIgnoreCase));
    }

    // Free-text keyword search: the trimmed query must appear as a literal case-insensitive
    // substring in any of the four text fields. SQL wildcard and escape characters inside the
    // query keep their literal meaning.
    private static IQueryable<VehicleListing> ApplyKeywordFilter(
        IQueryable<VehicleListing> listings,
        LacunaAutoDbContext dbContext,
        string keyword)
    {
        if (dbContext.Database.IsNpgsql())
        {
            var containsPattern = $"%{EscapeLikePattern(keyword)}%";
            return listings.Where(listing =>
                EF.Functions.ILike(listing.Make, containsPattern, "\\") ||
                EF.Functions.ILike(listing.Model, containsPattern, "\\") ||
                (listing.TrimOrVariant != null && EF.Functions.ILike(listing.TrimOrVariant, containsPattern, "\\")) ||
                (listing.Location != null && EF.Functions.ILike(listing.Location, containsPattern, "\\")));
        }

        return listings.Where(listing =>
            listing.Make.Contains(keyword, StringComparison.InvariantCultureIgnoreCase) ||
            listing.Model.Contains(keyword, StringComparison.InvariantCultureIgnoreCase) ||
            (listing.TrimOrVariant != null &&
                listing.TrimOrVariant.Contains(keyword, StringComparison.InvariantCultureIgnoreCase)) ||
            (listing.Location != null &&
                listing.Location.Contains(keyword, StringComparison.InvariantCultureIgnoreCase)));
    }

    // The currency code is a source value: the trimmed stored code is matched exactly and
    // case-insensitively, and SQL wildcard characters in the request keep their literal meaning.
    private static IQueryable<VehicleListing> ApplyCurrencyFilter(
        IQueryable<VehicleListing> listings,
        LacunaAutoDbContext dbContext,
        string currency)
    {
        if (dbContext.Database.IsNpgsql())
        {
            var escapedCurrency = EscapeLikePattern(currency);
            return listings.Where(
                listing => EF.Functions.ILike(listing.OriginalCurrencyCode.Trim(), escapedCurrency, "\\"));
        }

        return listings.Where(
            listing => string.Equals(
                listing.OriginalCurrencyCode.Trim(), currency, StringComparison.InvariantCultureIgnoreCase));
    }

    // Amounts are compared only inside the currency the request selected, so a 20000 EUR listing
    // is never matched by a 20000 USD bound.
    private static IQueryable<VehicleListing> ApplyCurrencyPriceBounds(
        IQueryable<VehicleListing> listings,
        decimal? priceFrom,
        decimal? priceTo)
    {
        if (priceFrom is not null)
        {
            listings = listings.Where(listing => listing.Price >= priceFrom.Value);
        }

        if (priceTo is not null)
        {
            listings = listings.Where(listing => listing.Price <= priceTo.Value);
        }

        return listings;
    }

    private static IQueryable<VehicleListing> ApplyYearBounds(
        IQueryable<VehicleListing> listings,
        int? yearFrom,
        int? yearTo)
    {
        if (yearFrom is not null)
        {
            listings = listings.Where(listing => listing.Year >= yearFrom.Value);
        }

        if (yearTo is not null)
        {
            listings = listings.Where(listing => listing.Year <= yearTo.Value);
        }

        return listings;
    }

    private static IOrderedQueryable<VehicleListing> ApplySort(IQueryable<VehicleListing> listings, string? sort)
    {
        // Every direction ends with ID ascending so listings that tie on the sorted field keep a
        // stable order across pages and providers.
        return sort switch
        {
            _sortYearDesc => listings
                .OrderByDescending(listing => listing.Year)
                .ThenBy(listing => listing.Id),
            _sortYearAsc => listings
                .OrderBy(listing => listing.Year)
                .ThenBy(listing => listing.Id),
            _sortMileageAsc => listings
                .OrderBy(listing => listing.Mileage)
                .ThenBy(listing => listing.Id),
            _sortMileageDesc => listings
                .OrderByDescending(listing => listing.Mileage)
                .ThenBy(listing => listing.Id),
            _sortPriceAsc => listings
                .OrderBy(listing => listing.Price)
                .ThenBy(listing => listing.Id),
            _sortPriceDesc => listings
                .OrderByDescending(listing => listing.Price)
                .ThenBy(listing => listing.Id),
            _ => listings.OrderBy(listing => listing.Id)
        };
    }

    // Only the paged route offers mileage and price ordering, and a price ordering is accepted here
    // only as a name: its pairing with a source currency is validated with the other filters.
    // An unsupported value keeps the default ID order instead of failing the request.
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

    private static string? NormalizeSort(string? sort)
    {
        if (string.IsNullOrWhiteSpace(sort))
        {
            return null;
        }

        var normalizedSort = sort.Trim();
        return normalizedSort is _sortYearDesc or _sortYearAsc ? normalizedSort : null;
    }

    private static bool TryParsePagination(
        string? page,
        string? pageSize,
        out int normalizedPage,
        out int normalizedPageSize,
        out string parseError)
    {
        if (!TryParsePositiveQueryValue(page, "page", _defaultPage, out normalizedPage, out parseError))
        {
            normalizedPageSize = _defaultPageSize;
            return false;
        }

        if (!TryParsePositiveQueryValue(pageSize, "pageSize", _defaultPageSize, out normalizedPageSize, out parseError))
        {
            return false;
        }

        if (normalizedPageSize > _maxPageSize)
        {
            parseError = $"Query parameter 'pageSize' must be between 1 and {_maxPageSize}.";
            return false;
        }

        parseError = string.Empty;
        return true;
    }

    private static bool TryParsePositiveQueryValue(
        string? value,
        string parameterName,
        int defaultValue,
        out int parsedValue,
        out string parseError)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            parsedValue = defaultValue;
            parseError = string.Empty;
            return true;
        }

        if (!int.TryParse(value.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedValue))
        {
            parseError = $"Query parameter '{parameterName}' must be a valid 32-bit integer.";
            return false;
        }

        if (parsedValue < 1)
        {
            parseError = $"Query parameter '{parameterName}' must be greater than or equal to 1.";
            return false;
        }

        parseError = string.Empty;
        return true;
    }

    private static bool TryParseYearBounds(
        string? yearFrom,
        string? yearTo,
        out int? normalizedYearFrom,
        out int? normalizedYearTo,
        out string parseError)
    {
        if (!TryParseYearValue(yearFrom, "yearFrom", out normalizedYearFrom, out parseError))
        {
            normalizedYearTo = null;
            return false;
        }

        if (!TryParseYearValue(yearTo, "yearTo", out normalizedYearTo, out parseError))
        {
            return false;
        }

        if (normalizedYearFrom > normalizedYearTo)
        {
            parseError = "Query parameter 'yearFrom' must be less than or equal to 'yearTo'.";
            return false;
        }

        parseError = string.Empty;
        return true;
    }

    private static bool TryParseYearValue(
        string? value,
        string parameterName,
        out int? parsedYear,
        out string parseError)
    {
        parsedYear = null;

        if (string.IsNullOrWhiteSpace(value))
        {
            parseError = string.Empty;
            return true;
        }

        if (!int.TryParse(value.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var yearValue))
        {
            parseError = $"Query parameter '{parameterName}' must be a valid 32-bit integer.";
            return false;
        }

        if (yearValue < _minModelYear || yearValue > _maxModelYear)
        {
            parseError = $"Query parameter '{parameterName}' must be between {_minModelYear} and {_maxModelYear}.";
            return false;
        }

        parsedYear = yearValue;
        parseError = string.Empty;
        return true;
    }

    private static bool TryParseMileageBound(
        string? value,
        string parameterName,
        out int? normalizedValue,
        out string parseError)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            normalizedValue = null;
            parseError = string.Empty;
            return true;
        }

        if (!int.TryParse(value.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedValue))
        {
            normalizedValue = null;
            parseError =
                $"Query parameter '{parameterName}' must be a whole number of kilometers between 0 and {int.MaxValue}.";
            return false;
        }

        if (parsedValue < 0)
        {
            normalizedValue = null;
            parseError = $"Query parameter '{parameterName}' must be greater than or equal to 0.";
            return false;
        }

        normalizedValue = parsedValue;
        parseError = string.Empty;
        return true;
    }

    // The persisted currency column is char(3), so an accepted request value has the same shape:
    // three ASCII letters. Anything shorter or longer, a digit, punctuation, or several codes is
    // rejected instead of guessed at, and a well-formed but unused code simply matches nothing.
    private static bool TryParseCurrencyCode(
        string? value,
        out string? normalizedCurrency,
        out string parseError)
    {
        normalizedCurrency = null;
        parseError = string.Empty;

        if (string.IsNullOrWhiteSpace(value))
        {
            return true;
        }

        var candidateCurrency = value.Trim();
        if (candidateCurrency.Length != _currencyCodeLength ||
            !candidateCurrency.All(character => character is >= 'a' and <= 'z' or >= 'A' and <= 'Z'))
        {
            parseError = $"Query parameter 'currency' must be a {_currencyCodeLength}-letter currency code.";
            return false;
        }

        normalizedCurrency = candidateCurrency;
        return true;
    }

    private static bool TryParsePriceBound(
        string? value,
        string parameterName,
        out decimal? normalizedValue,
        out string parseError)
    {
        normalizedValue = null;
        parseError = string.Empty;

        if (string.IsNullOrWhiteSpace(value))
        {
            return true;
        }

        var candidatePrice = value.Trim();

        // Group separators and exponent notation are not part of the stored amount shape, so they
        // are rejected rather than silently reinterpreted.
        if (!decimal.TryParse(candidatePrice, _priceNumberStyles, CultureInfo.InvariantCulture, out var parsedPrice))
        {
            parseError = BuildPriceBoundError(parameterName);
            return false;
        }

        if (parsedPrice < _minPriceAmount)
        {
            parseError = $"Query parameter '{parameterName}' must be greater than or equal to 0.";
            return false;
        }

        if (parsedPrice > _maxPriceAmount)
        {
            parseError = $"Query parameter '{parameterName}' must be less than or equal to {_maxPriceAmount.ToString("0.00", CultureInfo.InvariantCulture)}.";
            return false;
        }

        if (CountFractionalDigits(candidatePrice) > _maxPriceFractionalDigits)
        {
            parseError = BuildPriceBoundError(parameterName);
            return false;
        }

        normalizedValue = parsedPrice;
        return true;
    }

    private static string BuildPriceBoundError(string parameterName)
    {
        return
            $"Query parameter '{parameterName}' must be a monetary amount between 0 and " +
            $"{_maxPriceAmount.ToString("0.00", CultureInfo.InvariantCulture)} with at most " +
            $"{_maxPriceFractionalDigits} decimal places.";
    }

    private static int CountFractionalDigits(string value)
    {
        var separatorIndex = value.IndexOf('.', StringComparison.Ordinal);
        return separatorIndex < 0 ? 0 : value.Length - separatorIndex - 1;
    }

    private static ProblemHttpResult CreateInvalidPaginationProblem(HttpContext context, string detail)
    {
        return TypedResults.Problem(
            statusCode: StatusCodes.Status400BadRequest,
            title: "Invalid pagination parameters.",
            detail: detail,
            extensions: new Dictionary<string, object?>
            {
                ["traceId"] = context.TraceIdentifier
            });
    }

    private static ProblemHttpResult CreateInvalidFilterProblem(HttpContext context, string title, string detail)
    {
        return TypedResults.Problem(
            statusCode: StatusCodes.Status400BadRequest,
            title: title,
            detail: detail,
            extensions: new Dictionary<string, object?>
            {
                ["traceId"] = context.TraceIdentifier
            });
    }

    private static string? NormalizeOptionalText(string? value)
    {
        return string.IsNullOrWhiteSpace(value) ? null : value.Trim();
    }

    private static bool TryParseOptionalEnum<TEnum>(string? value, out TEnum? parsedValue)
        where TEnum : struct, Enum
    {
        parsedValue = null;
        var normalizedValue = NormalizeOptionalText(value);
        if (normalizedValue is null)
        {
            return true;
        }

        if (!Enum.GetNames<TEnum>().Contains(normalizedValue, StringComparer.OrdinalIgnoreCase) ||
            !Enum.TryParse<TEnum>(normalizedValue, ignoreCase: true, out var enumValue))
        {
            return false;
        }

        parsedValue = enumValue;
        return true;
    }

    private static string EscapeLikePattern(string value)
    {
        return value
            .Replace("\\", "\\\\", StringComparison.Ordinal)
            .Replace("%", "\\%", StringComparison.Ordinal)
            .Replace("_", "\\_", StringComparison.Ordinal);
    }

    private static string BuildSearchQueryHash(string searchQuery)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(searchQuery));
        return Convert.ToHexString(hash.AsSpan(0, 8));
    }

    private static IQueryable<PublicListingProjection> SelectPublicListingProjection(IQueryable<VehicleListing> listings)
    {
        return listings.Select(
            listing =>
                new PublicListingProjection
                {
                    Id = listing.Id,
                    Make = listing.Make,
                    Model = listing.Model,
                    TrimOrVariant = listing.TrimOrVariant,
                    Year = listing.Year,
                    Price = listing.Price,
                    OriginalCurrencyCode = listing.OriginalCurrencyCode,
                    Mileage = listing.Mileage,
                    FuelType = listing.FuelType,
                    Transmission = listing.Transmission,
                    BodyType = listing.BodyType,
                    Location = listing.Location,
                    ImageUrl = listing.ImageUrl,
                    IsNew = listing.IsNew
                });
    }

    private static PublicListingCardDto MapPublicListingCard(PublicListingProjection listing)
    {
        return new PublicListingCardDto
        {
            Id = listing.Id,
            Make = listing.Make,
            Model = listing.Model,
            TrimOrVariant = listing.TrimOrVariant,
            Year = listing.Year,
            Price = listing.Price,
            OriginalCurrencyCode = listing.OriginalCurrencyCode,
            Mileage = listing.Mileage,
            FuelType = listing.FuelType?.ToString(),
            Transmission = listing.Transmission?.ToString(),
            BodyType = listing.BodyType?.ToString(),
            Location = listing.Location,
            ImageUrl = listing.ImageUrl,
            IsNew = listing.IsNew
        };
    }

    private sealed class PublicListingProjection
    {
        public required int Id { get; init; }

        public required string Make { get; init; }

        public required string Model { get; init; }

        public string? TrimOrVariant { get; init; }

        public required int Year { get; init; }

        public required decimal Price { get; init; }

        public required string OriginalCurrencyCode { get; init; }

        public required int Mileage { get; init; }

        public FuelType? FuelType { get; init; }

        public TransmissionType? Transmission { get; init; }

        public BodyType? BodyType { get; init; }

        public string? Location { get; init; }

        public string? ImageUrl { get; init; }

        public required bool IsNew { get; init; }
    }
}
