namespace LacunaAuto.UI.Shared.Models;

/// <summary>
/// Presentation model for the listing details screen: every card field, plus the listing's ordered
/// photos. <see cref="VehicleListingCardModel.ImageUrl" /> and the first entry of
/// <see cref="Images" /> are the same cover.
/// </summary>
public sealed class VehicleListingDetailsModel
{
    public required int Id { get; init; }
    public required string Make { get; init; }
    public required string Model { get; init; }
    public string? TrimOrVariant { get; init; }
    public required int Year { get; init; }
    public required decimal Price { get; init; }

    /// <summary>
    /// The currency in which this listing's price is originally expressed.
    /// This is displayed to users and is NOT replaced by user's preferred currency.
    /// </summary>
    public required string OriginalCurrencyCode { get; init; }

    public required int Mileage { get; init; }
    public FuelType? FuelType { get; init; }
    public TransmissionType? Transmission { get; init; }
    public BodyType? BodyType { get; init; }
    public string? Location { get; init; }

    /// <summary>
    /// The cover: the first of the listing's ordered photos, or the stored singleton reference when
    /// the listing has no ordered photos.
    /// </summary>
    public string? ImageUrl { get; init; }

    /// <summary>
    /// The listing's own public contact, exactly as the details route reported it, or null when the
    /// listing supplies none. A card model has no such field, and the value never reaches an account.
    /// </summary>
    public string? PublicPhone { get; init; }

    public bool IsNew { get; init; }

    /// <summary>
    /// The listing's photos in the listing's own order, empty when it has none.
    /// </summary>
    public IReadOnlyList<ListingImageModel> Images { get; init; } = [];
}
