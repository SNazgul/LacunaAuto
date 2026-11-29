using LacunaAuto.UI.Shared.Filters;

namespace LacunaAuto.UI.Shared.Tests;

// Local input rules for the /listings year range. The screen relies on these rules to reject
// invalid input before any listings request is issued.
public sealed class YearRangeFilterTests
{
    [Theory]
    [InlineData(null, null)]
    [InlineData("", "")]
    [InlineData("   ", "\t ")]
    public void Parse_ShouldTreatBlankInputAsUnsetBound(string? fromText, string? toText)
    {
        var result = YearRangeFilter.Parse(fromText, toText);

        Assert.True(result.IsValid);
        Assert.Equal(YearRangeValidationError.None, result.Error);
        Assert.Null(result.YearFrom);
        Assert.Null(result.YearTo);
        Assert.False(result.IsFromInvalid);
        Assert.False(result.IsToInvalid);
    }

    [Theory]
    [InlineData("2022", "2024", 2022, 2024)]
    [InlineData("2022", null, 2022, null)]
    [InlineData(null, "2024", null, 2024)]
    [InlineData(" 2022 ", " 2024 ", 2022, 2024)]
    [InlineData("1886", "1886", 1886, 1886)]
    [InlineData("1886", "9999", 1886, 9999)]
    [InlineData("9999", "9999", 9999, 9999)]
    public void Parse_ShouldAcceptInclusiveBoundsInsideTheAllowedRange(
        string? fromText,
        string? toText,
        int? expectedFrom,
        int? expectedTo)
    {
        var result = YearRangeFilter.Parse(fromText, toText);

        Assert.True(result.IsValid);
        Assert.Equal(expectedFrom, result.YearFrom);
        Assert.Equal(expectedTo, result.YearTo);
    }

    [Theory]
    [InlineData("abc")]
    [InlineData("20 23")]
    [InlineData("2023.0")]
    [InlineData("2,023")]
    [InlineData("-2023")]
    [InlineData("+2023")]
    [InlineData("20_23")]
    [InlineData("0x7EA")]
    [InlineData("1e3")]
    [InlineData("٢٠٢٣")]
    [InlineData("year")]
    public void Parse_ShouldRejectMalformedYearText(string malformedText)
    {
        var result = YearRangeFilter.Parse(malformedText, null);

        Assert.False(result.IsValid);
        Assert.Equal(YearRangeValidationError.InvalidFormat, result.Error);
        Assert.True(result.IsFromInvalid);
        Assert.Null(result.YearFrom);
        Assert.Null(result.YearTo);
    }

    [Theory]
    [InlineData("1885")]
    [InlineData("10000")]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("2147483647")]
    [InlineData("99999999999999999999")]
    public void Parse_ShouldRejectYearsOutsideTheAllowedRange(string outOfRangeText)
    {
        var result = YearRangeFilter.Parse(null, outOfRangeText);

        Assert.False(result.IsValid);
        Assert.Equal(YearRangeValidationError.InvalidFormat, result.Error);
        Assert.True(result.IsToInvalid);
        Assert.False(result.IsFromInvalid);
        Assert.Null(result.YearFrom);
        Assert.Null(result.YearTo);
    }

    [Theory]
    [InlineData("2024", "2023")]
    [InlineData("9999", "1886")]
    [InlineData("2023", "1886")]
    public void Parse_ShouldRejectInvertedRange(string fromText, string toText)
    {
        var result = YearRangeFilter.Parse(fromText, toText);

        Assert.False(result.IsValid);
        Assert.Equal(YearRangeValidationError.InvertedRange, result.Error);
        Assert.True(result.IsFromInvalid);
        Assert.True(result.IsToInvalid);
        Assert.Null(result.YearFrom);
        Assert.Null(result.YearTo);
    }

    [Fact]
    public void Parse_ShouldReportFormatErrorWhenAnyBoundIsMalformed()
    {
        var result = YearRangeFilter.Parse("2024", "abc");

        Assert.False(result.IsValid);
        Assert.Equal(YearRangeValidationError.InvalidFormat, result.Error);
        Assert.False(result.IsFromInvalid);
        Assert.True(result.IsToInvalid);
        Assert.Null(result.YearFrom);
        Assert.Null(result.YearTo);
    }

    [Fact]
    public void Parse_ShouldKeepBothBoundsValidWhenOnlyOneBoundIsSet()
    {
        var lowerOnly = YearRangeFilter.Parse("2024", " ");
        var upperOnly = YearRangeFilter.Parse(" ", "2024");

        Assert.True(lowerOnly.IsValid);
        Assert.Equal(2024, lowerOnly.YearFrom);
        Assert.Null(lowerOnly.YearTo);

        Assert.True(upperOnly.IsValid);
        Assert.Null(upperOnly.YearFrom);
        Assert.Equal(2024, upperOnly.YearTo);
    }

    [Fact]
    public void YearRangeBounds_ShouldMatchThePersistedYearConstraint()
    {
        Assert.Equal(1886, YearRangeFilter.MinYear);
        Assert.Equal(9999, YearRangeFilter.MaxYear);
    }
}
