namespace LacunaAuto.UI.Shared.Models;

/// <summary>
/// One photo of a listing, carrying the listing's own order position and the external reference.
/// </summary>
public sealed class ListingImageModel
{
    /// <summary>
    /// One-based place in the listing's photo order. The smallest position is the cover.
    /// </summary>
    public int Position { get; init; }

    public required string Url { get; init; }
}
