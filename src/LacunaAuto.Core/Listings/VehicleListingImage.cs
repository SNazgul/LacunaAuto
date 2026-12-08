namespace LacunaAuto.Core.Listings;

/// <summary>
/// One ordered photo of a vehicle listing. Only the position inside the listing's own order and
/// the external reference to the file are stored; the image bytes always live outside the database.
/// </summary>
public sealed class VehicleListingImage
{
    public int Id { get; set; }

    public int ListingId { get; set; }

    /// <summary>
    /// One-based place in this listing's photo order. The smallest position is the cover.
    /// </summary>
    public int Position { get; set; }

    /// <summary>
    /// Reference to the stored file: an absolute HTTP(S) URL or a site-relative path. Never image
    /// content and never a data URI.
    /// </summary>
    public string Url { get; set; } = string.Empty;
}
