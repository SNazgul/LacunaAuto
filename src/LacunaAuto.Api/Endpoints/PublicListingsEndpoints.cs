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

                    var publishedListings = await SelectPublicListingProjection(
                            dbContext,
                            orderedListingsQuery,
                            detailsOnly: false)
                        .ToListAsync(cancellationToken);

                    // A card needs one reference: the cover the store already resolved beside the rest
                    // of the card fields.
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
            .WithDescription("Returns the fields used by the current details screen plus the listing's photos in the listing's own order. `imageUrl` is the cover: the first ordered photo, or the listing's stored singleton reference when it has no ordered photos. `publicPhone` is the listing's own public contact as stored when supplied; it appears on this route only and never on a catalog or Home card. Unpublished and missing listings return 404, and an unpublished listing's photos are never read.")
            .ProducesProblem(StatusCodes.Status500InternalServerError);

        return endpoints;
    }

    private static async Task<Results<Ok<PublicListingDetailsDto>, NotFound>> GetListingAsync(
        int id, LacunaAutoDbContext dbContext, CancellationToken cancellationToken)
    {
        var listing = await SelectPublicListingProjection(
                dbContext,
                dbContext.Listings.AsNoTracking()
                    .Where(listing => listing.IsPublished && listing.Id == id),
                detailsOnly: true)
            .SingleOrDefaultAsync(cancellationToken);

        if (listing is null)
        {
            return TypedResults.NotFound();
        }

        // The photos arrive through the same published-only read the listing itself used, so an
        // unpublished listing has no photo set to leak even if photo rows exist for it.
        var imagesByListingId = await LoadPublishedListingImagesAsync(dbContext, [id], cancellationToken);

        return TypedResults.Ok(MapPublicListingDetails(listing, imagesByListingId));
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
        // The page window is closed over the listing keys first, so the store resolves a cover only for
        // the listings this page actually shows. Without the key window the cover read runs once per row
        // the sort walked past on its way to the window - a deep page asked for eight cards and the
        // store paid for ten thousand cover lookups.
        var pageListingIdsQuery = ApplySort(filteredListingsQuery, normalizedSort)
            .Skip(offset)
            .Take(normalizedPageSize)
            .Select(listing => listing.Id);

        // Every card field, its cover included, still comes back in one read of the page's own window:
        // the filters and the published-only predicate stay on the outer read, and the same sort
        // expression is reapplied there, so the window is only ever a narrowing of the page - never the
        // only thing keeping an unpublished listing out, and never the only thing giving the page its
        // order.
        var pageItems = await SelectPublicListingProjection(
                dbContext,
                ApplySort(
                    filteredListingsQuery.Where(listing => pageListingIdsQuery.Contains(listing.Id)),
                    normalizedSort),
                detailsOnly: false)
            .ToListAsync(cancellationToken);

        return TypedResults.Ok(
            new PublicListingsPageDto
            {
                Items = pageItems
                    .Select(MapPublicListingCard)
                    .ToList(),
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

    // The read every public listing route shares. `detailsOnly` decides the shape: a card read never
    // asks the store for the contact column at all, while a details read takes it in the same row query.
    // The contact is the listing's own column - never read from or joined to an account - and this
    // projection only ever runs over published listings.
    private static IQueryable<PublicListingProjection> SelectPublicListingProjection(
        LacunaAutoDbContext dbContext,
        IQueryable<VehicleListing> listings,
        bool detailsOnly = false)
    {
        // Two selects rather than one select with a condition, so the card SQL holds no reference to
        // the contact column instead of a branch that still reads it. The cover is chosen by the store,
        // in the listing's own deterministic order (position first, stored row id last), and only that
        // one reference leaves the database; a catalog read never loads every photo of every card.
        if (!detailsOnly)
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
                        CoverUrl = dbContext.ListingImages
                            .Where(image => image.ListingId == listing.Id)
                            .OrderBy(image => image.Position)
                            .ThenBy(image => image.Id)
                            .Select(image => image.Url)
                            .FirstOrDefault(),
                        IsNew = listing.IsNew
                    });
        }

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
                    PublicPhone = listing.PublicPhone,
                    CoverUrl = dbContext.ListingImages
                        .Where(image => image.ListingId == listing.Id)
                        .OrderBy(image => image.Position)
                        .ThenBy(image => image.Id)
                        .Select(image => image.Url)
                        .FirstOrDefault(),
                    IsNew = listing.IsNew
                });
    }

    // Photos reach a public route only through a published listing: the join runs the published-only
    // predicate inside the photo read itself, so an unpublished listing's photos are never loaded to
    // be filtered out later. Each listing's photos come back in that listing's own deterministic order
    // - position first, row id last - which is also the order the details contract exposes.
    private static async Task<IReadOnlyDictionary<int, List<PublicListingImageDto>>> LoadPublishedListingImagesAsync(
        LacunaAutoDbContext dbContext,
        int[] listingIds,
        CancellationToken cancellationToken)
    {
        if (listingIds.Length == 0)
        {
            return new Dictionary<int, List<PublicListingImageDto>>();
        }

        var imageRows = await (
            from image in dbContext.ListingImages.AsNoTracking()
            join listing in dbContext.Listings on image.ListingId equals listing.Id
            where listingIds.Contains(image.ListingId) && listing.IsPublished
            orderby image.ListingId, image.Position, image.Id
            select new { image.ListingId, image.Position, image.Url })
            .ToListAsync(cancellationToken);

        var imagesByListingId = new Dictionary<int, List<PublicListingImageDto>>(listingIds.Length);
        foreach (var imageRow in imageRows)
        {
            if (!imagesByListingId.TryGetValue(imageRow.ListingId, out var listingImages))
            {
                listingImages = [];
                imagesByListingId[imageRow.ListingId] = listingImages;
            }

            listingImages.Add(new PublicListingImageDto
            {
                Position = imageRow.Position,
                Url = imageRow.Url
            });
        }

        return imagesByListingId;
    }

    // The cover is the first photo of the listing's own order, already resolved by the store inside the
    // projection. A listing that has no ordered photos - a row written before the gallery existed, a
    // database whose stored value the photo column would not accept, or a database rolled back below
    // this change - falls back to the singleton reference it has always carried, and a listing with
    // neither shows no image at all.
    private static string? ResolveCoverUrl(PublicListingProjection listing)
    {
        return listing.CoverUrl ?? listing.ImageUrl;
    }

    private static PublicListingCardDto MapPublicListingCard(PublicListingProjection listing)
    {
        // A card stays the shape it already was: the contact belongs to the details contract only.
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
            ImageUrl = ResolveCoverUrl(listing),
            IsNew = listing.IsNew
        };
    }

    // Details keep every card field identical to the card contract and add only the ordered photos and
    // the listing's own contact, so a card and its details screen can never disagree about the cover.
    private static PublicListingDetailsDto MapPublicListingDetails(
        PublicListingProjection listing,
        IReadOnlyDictionary<int, List<PublicListingImageDto>> imagesByListingId)
    {
        return new PublicListingDetailsDto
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
            ImageUrl = ResolveCoverUrl(listing),
            // The UI validates the stored value before constructing a telephone link.
            PublicPhone = listing.PublicPhone,
            IsNew = listing.IsNew,
            Images = imagesByListingId.TryGetValue(listing.Id, out var listingImages)
                ? listingImages
                : []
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

        // The listing's own stored singleton reference, kept exactly as the row holds it.
        public string? ImageUrl { get; init; }

        // The first photo of this listing's own order as the store resolved it, or null when the
        // listing has no ordered photos.
        public string? CoverUrl { get; init; }

        // The listing's own contact as the row holds it. Only a details read selects it.
        public string? PublicPhone { get; init; }

        public required bool IsNew { get; init; }
    }
}
