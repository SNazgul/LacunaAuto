using System.Globalization;
using LacunaAuto.UI.Shared.Filters;
using LacunaAuto.UI.Shared.Models;

namespace LacunaAuto.Web.Client.Services;

/// <summary>
/// The <c>/listings</c> URL contract: exactly the filters, search, sort, and page that belong to
/// the listings request the screen actually issued. Nothing that is only a draft — typed search
/// text, a combobox query, or an uncommitted year, mileage, or price field — is ever part of it,
/// so a link, a refresh, and browser Back/Forward all describe one applied request.
///
/// Parsing is deliberately total. A malformed, out-of-range, unsupported, or inverted value is
/// dropped instead of being forwarded, which keeps a hand-written or stale link from producing a
/// request the API would answer with a 400 ProblemDetails, and keeps every control in the UI in
/// step with the request that was really made. Dependent values follow the same API rules the
/// screen already enforces: a model needs a make, and a price bound or a price ordering needs its
/// source currency.
/// </summary>
public sealed record ListingsAppliedQuery(
    string? Make,
    string? Model,
    string? Location,
    string? Keyword,
    int? YearFrom,
    int? YearTo,
    int? MileageFrom,
    int? MileageTo,
    string? FuelType,
    string? Transmission,
    string? BodyType,
    string? Currency,
    decimal? PriceFrom,
    decimal? PriceTo,
    string? Sort,
    int Page)
{
    public const int DefaultPage = 1;

    private const string _routePath = "/listings";
    private const int _minMileage = 0;
    private const decimal _minPriceAmount = 0m;
    private const decimal _maxPriceAmount = 9999999999.99m;
    private const int _maxPriceFractionalDigits = 2;
    private const int _currencyCodeLength = 3;

    private static readonly string[] _supportedSorts =
        ["year-desc", "year-asc", "mileage-asc", "mileage-desc", "price-asc", "price-desc"];
    private static readonly string[] _priceSorts = ["price-asc", "price-desc"];

    /// <summary>
    /// Reads the contract out of a full URL (absolute or app-relative). Unknown parameter names
    /// are ignored, a repeated name keeps its last value exactly like the browser does, and an
    /// unusable value is unset rather than rejected, so the result is always a requestable page.
    /// </summary>
    public static ListingsAppliedQuery Parse(string? url)
    {
        var values = ReadQueryValues(url);

        var make = ReadText(values, "make");
        var model = ReadText(values, "model");

        // The API rejects a model without a make, so a link that carries only one of them keeps
        // the make and drops the dependent model instead of issuing a request that must fail.
        if (make is null)
        {
            model = null;
        }

        var (yearFrom, yearTo) = ReadYearBounds(values);
        var (mileageFrom, mileageTo) = ReadMileageBounds(values);

        var currency = ReadCurrency(values);
        var (priceFrom, priceTo) = ReadPriceBounds(values);
        var sort = ReadSort(values);

        // An amount is only comparable inside the currency it was entered for, and the API rejects a
        // price bound or a price ordering without one, so both travel with the currency that made
        // them mean anything.
        if (currency is null)
        {
            priceFrom = null;
            priceTo = null;
            if (Array.IndexOf(_priceSorts, sort) >= 0)
            {
                sort = null;
            }
        }

        return new ListingsAppliedQuery(
            make,
            model,
            ReadText(values, "location"),
            ReadText(values, "q"),
            yearFrom,
            yearTo,
            mileageFrom,
            mileageTo,
            ReadEnumName<FuelType>(values, "fuelType"),
            ReadEnumName<TransmissionType>(values, "transmission"),
            ReadEnumName<BodyType>(values, "bodyType"),
            currency,
            priceFrom,
            priceTo,
            sort,
            ReadPage(values));
    }

    /// <summary>
    /// Writes the contract back out in one fixed parameter order, so the same applied state always
    /// produces byte-identical links. Page 1 is the default page and is left out, exactly as an
    /// unset filter is, which keeps a plain browse of the first page on the plain route.
    /// </summary>
    public string BuildUrl()
    {
        var queryValues = new List<string>(16);

        AddText(queryValues, "make", Make);
        AddText(queryValues, "model", Model);
        AddText(queryValues, "location", Location);
        AddText(queryValues, "q", Keyword);
        AddNumber(queryValues, "yearFrom", YearFrom);
        AddNumber(queryValues, "yearTo", YearTo);
        AddNumber(queryValues, "mileageFrom", MileageFrom);
        AddNumber(queryValues, "mileageTo", MileageTo);
        AddText(queryValues, "fuelType", FuelType);
        AddText(queryValues, "transmission", Transmission);
        AddText(queryValues, "bodyType", BodyType);
        AddText(queryValues, "currency", Currency);
        AddPrice(queryValues, "priceFrom", PriceFrom);
        AddPrice(queryValues, "priceTo", PriceTo);
        AddText(queryValues, "sort", Sort);

        if (Page > DefaultPage)
        {
            queryValues.Add($"page={Page.ToString(CultureInfo.InvariantCulture)}");
        }

        return queryValues.Count == 0
            ? _routePath
            : $"{_routePath}?{string.Join("&", queryValues)}";
    }

    private static Dictionary<string, string> ReadQueryValues(string? url)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(url))
        {
            return values;
        }

        // The query is read by plain splitting instead of through Uri so a malformed link can
        // never throw its way out of the screen. A fragment is not part of the contract, and a
        // '+' stays an ordinary character because applied values are written with %XX escapes.
        var pathAndQuery = url;
        var fragmentIndex = pathAndQuery.IndexOf('#');
        if (fragmentIndex >= 0)
        {
            pathAndQuery = pathAndQuery[..fragmentIndex];
        }

        var queryIndex = pathAndQuery.IndexOf('?');
        if (queryIndex < 0)
        {
            return values;
        }

        foreach (var pair in pathAndQuery[(queryIndex + 1)..].Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var separatorIndex = pair.IndexOf('=');
            if (separatorIndex <= 0)
            {
                continue;
            }

            var name = Unescape(pair[..separatorIndex]);
            if (name.Length == 0)
            {
                continue;
            }

            values[name] = Unescape(pair[(separatorIndex + 1)..]);
        }

        return values;
    }

    private static string Unescape(string value)
    {
        try
        {
            return Uri.UnescapeDataString(value);
        }
        catch (ArgumentException)
        {
            // A broken percent escape is kept verbatim: the value is then simply an ordinary,
            // usually unmatched, filter value instead of an exception in the screen.
            return value;
        }
    }

    private static string? ReadText(Dictionary<string, string> values, string name)
    {
        if (!values.TryGetValue(name, out var value))
        {
            return null;
        }

        var normalized = value.Trim();
        return normalized.Length == 0 ? null : normalized;
    }

    private static (int? YearFrom, int? YearTo) ReadYearBounds(Dictionary<string, string> values)
    {
        // The same rules and the same inclusive bounds the on-screen year group applies, so one
        // hand-written link cannot apply a pair the filter itself would reject.
        var result = YearRangeFilter.Parse(
            values.TryGetValue("yearFrom", out var yearFrom) ? yearFrom : null,
            values.TryGetValue("yearTo", out var yearTo) ? yearTo : null);
        return result.IsValid ? (result.YearFrom, result.YearTo) : (null, null);
    }

    private static (int? MileageFrom, int? MileageTo) ReadMileageBounds(Dictionary<string, string> values)
    {
        var mileageFrom = ReadInteger(values, "mileageFrom", _minMileage);
        var mileageTo = ReadInteger(values, "mileageTo", _minMileage);
        if (mileageFrom is not null && mileageTo is not null && mileageFrom > mileageTo)
        {
            return (null, null);
        }

        return (mileageFrom, mileageTo);
    }

    private static (decimal? PriceFrom, decimal? PriceTo) ReadPriceBounds(Dictionary<string, string> values)
    {
        var priceFrom = ReadPrice(values, "priceFrom");
        var priceTo = ReadPrice(values, "priceTo");
        if (priceFrom is not null && priceTo is not null && priceFrom > priceTo)
        {
            return (null, null);
        }

        return (priceFrom, priceTo);
    }

    private static int? ReadInteger(Dictionary<string, string> values, string name, int minimum)
    {
        if (!values.TryGetValue(name, out var value))
        {
            return null;
        }

        var candidate = value.Trim();
        if (!int.TryParse(candidate, NumberStyles.None, CultureInfo.InvariantCulture, out var parsed))
        {
            return null;
        }

        return parsed < minimum ? null : parsed;
    }

    // The accepted shape is the persisted numeric(12,2) column: whole or at most two fractional
    // digits, no sign, no digit grouping, and no exponent notation, so the link and the amount the
    // API compares are the same number.
    private static decimal? ReadPrice(Dictionary<string, string> values, string name)
    {
        if (!values.TryGetValue(name, out var value))
        {
            return null;
        }

        var candidate = value.Trim();
        if (!decimal.TryParse(
                candidate,
                NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint,
                CultureInfo.InvariantCulture,
                out var parsed))
        {
            return null;
        }

        if (parsed < _minPriceAmount || parsed > _maxPriceAmount)
        {
            return null;
        }

        var separatorIndex = candidate.IndexOf('.', StringComparison.Ordinal);
        if (separatorIndex >= 0 && candidate.Length - separatorIndex - 1 > _maxPriceFractionalDigits)
        {
            return null;
        }

        return parsed;
    }

    // A currency code is the listing's own three-letter source value. It is upper-cased so the
    // restored selector matches the catalog option it came from, while the API still matches it
    // case-insensitively.
    private static string? ReadCurrency(Dictionary<string, string> values)
    {
        var candidate = ReadText(values, "currency");
        if (candidate is null || candidate.Length != _currencyCodeLength)
        {
            return null;
        }

        foreach (var character in candidate)
        {
            if (!IsAsciiLetter(character))
            {
                return null;
            }
        }

        return candidate.ToUpperInvariant();
    }

    private static string? ReadSort(Dictionary<string, string> values)
    {
        var candidate = ReadText(values, "sort");
        return candidate is not null && Array.IndexOf(_supportedSorts, candidate) >= 0 ? candidate : null;
    }

    // Enum filters travel by name only: a numeric value such as bodyType=3 is dropped instead of
    // silently becoming a choice, which is the same rule the API enforces with its 400 response.
    private static string? ReadEnumName<TEnum>(Dictionary<string, string> values, string name)
        where TEnum : struct, Enum
    {
        var candidate = ReadText(values, name);
        if (candidate is null)
        {
            return null;
        }

        foreach (var character in candidate)
        {
            if (!IsAsciiLetter(character))
            {
                return null;
            }
        }

        return Enum.TryParse<TEnum>(candidate, ignoreCase: true, out var parsed) && Enum.IsDefined(parsed)
            ? parsed.ToString()
            : null;
    }

    private static int ReadPage(Dictionary<string, string> values)
    {
        var page = ReadInteger(values, "page", DefaultPage);
        return page ?? DefaultPage;
    }

    private static bool IsAsciiLetter(char character)
    {
        return character is >= 'a' and <= 'z' or >= 'A' and <= 'Z';
    }

    private static void AddText(List<string> queryValues, string name, string? value)
    {
        if (!string.IsNullOrWhiteSpace(value))
        {
            queryValues.Add($"{name}={Uri.EscapeDataString(value.Trim())}");
        }
    }

    private static void AddNumber(List<string> queryValues, string name, int? value)
    {
        if (value is not null)
        {
            queryValues.Add($"{name}={value.Value.ToString(CultureInfo.InvariantCulture)}");
        }
    }

    private static void AddPrice(List<string> queryValues, string name, decimal? value)
    {
        if (value is not null)
        {
            queryValues.Add($"{name}={Uri.EscapeDataString(value.Value.ToString(CultureInfo.InvariantCulture))}");
        }
    }
}
