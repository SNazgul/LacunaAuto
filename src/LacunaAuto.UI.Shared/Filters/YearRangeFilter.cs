using System.Globalization;

namespace LacunaAuto.UI.Shared.Filters;

/// <summary>
/// Input rules for the optional inclusive model-year bounds used by the listings screen.
/// The rules mirror the persisted year constraint and the public API contract, so an invalid
/// pair is rejected before any listings request is issued.
/// </summary>
public static class YearRangeFilter
{
    public const int MinYear = 1886;
    public const int MaxYear = 9999;

    public static YearRangeParseResult Parse(string? fromText, string? toText)
    {
        var isFromParseable = TryParseBound(fromText, out var yearFrom);
        var isToParseable = TryParseBound(toText, out var yearTo);

        if (!isFromParseable || !isToParseable)
        {
            return new YearRangeParseResult(
                YearRangeValidationError.InvalidFormat,
                null,
                null,
                !isFromParseable,
                !isToParseable);
        }

        if (yearFrom is not null && yearTo is not null && yearFrom > yearTo)
        {
            return new YearRangeParseResult(
                YearRangeValidationError.InvertedRange,
                null,
                null,
                true,
                true);
        }

        return YearRangeParseResult.Valid(yearFrom, yearTo);
    }

    private static bool TryParseBound(string? text, out int? year)
    {
        year = null;
        if (string.IsNullOrWhiteSpace(text))
        {
            return true;
        }

        if (!int.TryParse(text.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var parsedYear))
        {
            return false;
        }

        if (parsedYear < MinYear || parsedYear > MaxYear)
        {
            return false;
        }

        year = parsedYear;
        return true;
    }
}
