namespace LacunaAuto.UI.Shared.Filters;

/// <summary>
/// Local validation outcome for the optional inclusive model-year range filter.
/// </summary>
public enum YearRangeValidationError
{
    None = 0,
    InvalidFormat = 1,
    InvertedRange = 2,
}

/// <summary>
/// Result of validating the two year-range inputs. Invalid results never carry applied bounds.
/// </summary>
public sealed record YearRangeParseResult(
    YearRangeValidationError Error,
    int? YearFrom,
    int? YearTo,
    bool IsFromInvalid,
    bool IsToInvalid)
{
    public bool IsValid => Error == YearRangeValidationError.None;

    public static YearRangeParseResult Valid(int? yearFrom, int? yearTo)
    {
        return new YearRangeParseResult(YearRangeValidationError.None, yearFrom, yearTo, false, false);
    }
}
