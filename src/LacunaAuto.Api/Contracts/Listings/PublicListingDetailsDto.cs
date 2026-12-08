using System.Text.Json.Serialization;

namespace LacunaAuto.Api.Contracts.Listings;

/// <summary>
/// The listing details contract: the same card fields the catalog and Home show, plus the listing's
/// ordered photos. <see cref="PublicListingCardDto.ImageUrl" /> stays the cover so a details reader
/// and a card reader agree on the first photo.
/// </summary>
public sealed class PublicListingDetailsDto
{
    public required int Id { get; init; }

    public required string Make { get; init; }

    public required string Model { get; init; }

    public string? TrimOrVariant { get; init; }

    public required int Year { get; init; }

    public required decimal Price { get; init; }

    public required string OriginalCurrencyCode { get; init; }

    public required int Mileage { get; init; }

    public string? FuelType { get; init; }

    public string? Transmission { get; init; }

    public string? BodyType { get; init; }

    public string? Location { get; init; }

    public string? ImageUrl { get; init; }

    /// <summary>
    /// The listing's own public contact, exactly as the listing stores it, or null when it supplies none.
    /// Only this details contract carries it, and it is never read from or joined to an account.
    /// </summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? PublicPhone { get; init; }

    public required bool IsNew { get; init; }

    /// <summary>
    /// The listing's photos in the listing's own order, empty when the listing has none.
    /// </summary>
    public required IReadOnlyList<PublicListingImageDto> Images { get; init; }
}
