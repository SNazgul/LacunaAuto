using LacunaAuto.Core.Listings;
using LacunaAuto.Data.Persistence;
using Microsoft.EntityFrameworkCore;

namespace LacunaAuto.Data.Initialization;

public static class DevelopmentListingsSeeder
{
    public static async Task SeedAsync(LacunaAutoDbContext dbContext, CancellationToken cancellationToken = default)
    {
        var seedCatalog = CreateSeedCatalog();
        var seedListingIds = seedCatalog.Select(entry => entry.Listing.Id).ToArray();

        var existingSeedListingsById = await dbContext.Listings
            .Where(listing => seedListingIds.Contains(listing.Id))
            .ToDictionaryAsync(listing => listing.Id, cancellationToken);

        // One read of every image row the seed owns, grouped by listing and already in the listing's
        // own order, so the reconciliation below never asks the database per listing.
        var existingImagesByListingId = (await dbContext.ListingImages
                .Where(image => seedListingIds.Contains(image.ListingId))
                .OrderBy(image => image.ListingId)
                .ThenBy(image => image.Position)
                .ThenBy(image => image.Id)
                .ToListAsync(cancellationToken))
            .GroupBy(image => image.ListingId)
            .ToDictionary(group => group.Key, group => group.ToList());

        foreach (var seedEntry in seedCatalog)
        {
            var seedListing = seedEntry.Listing;
            if (existingSeedListingsById.TryGetValue(seedListing.Id, out var existingListing))
            {
                MapListingValues(existingListing, seedListing);
            }
            else
            {
                dbContext.Listings.Add(seedListing);
            }

            SyncListingImages(dbContext, seedListing.Id, seedEntry.ImageUrls, existingImagesByListingId);
        }

        await dbContext.SaveChangesAsync(cancellationToken);

        if (dbContext.Database.IsNpgsql())
        {
            await dbContext.Database.ExecuteSqlRawAsync(
                """
                SELECT setval(
                    pg_get_serial_sequence('vehicle_listings', 'id'),
                    GREATEST(COALESCE((SELECT MAX(id) FROM vehicle_listings), 0), 1),
                    true);
                """,
                cancellationToken);
        }
    }

    // The ordered rows are the listing's photos; the listing's own image_url is kept as the cover
    // mirror so a reader that has not been updated - and a database rolled back below this change -
    // still finds the same first photo. A listing with no photos mirrors no value at all.
    private static void SyncListingImages(
        LacunaAutoDbContext dbContext,
        int listingId,
        IReadOnlyList<string> imageUrls,
        Dictionary<int, List<VehicleListingImage>> existingImagesByListingId)
    {
        var existingImages = existingImagesByListingId.TryGetValue(listingId, out var images)
            ? images
            : [];

        var existingImagesByPosition = new Dictionary<int, VehicleListingImage>();
        foreach (var existingImage in existingImages)
        {
            // Two rows that somehow claim the same position keep the first one in the deterministic
            // order; the seed rewrites it and removes the rest.
            existingImagesByPosition.TryAdd(existingImage.Position, existingImage);
        }

        for (var index = 0; index < imageUrls.Count; index++)
        {
            var position = index + 1;
            if (existingImagesByPosition.TryGetValue(position, out var existingImage))
            {
                existingImage.Url = imageUrls[index];
                continue;
            }

            dbContext.ListingImages.Add(new VehicleListingImage
            {
                ListingId = listingId,
                Position = position,
                Url = imageUrls[index]
            });
        }

        foreach (var existingImage in existingImages)
        {
            if (existingImage.Position > imageUrls.Count || !existingImagesByPosition.ContainsKey(existingImage.Position))
            {
                dbContext.ListingImages.Remove(existingImage);
            }
        }
    }

    private static void MapListingValues(VehicleListing target, VehicleListing source)
    {
        target.Make = source.Make;
        target.Model = source.Model;
        target.TrimOrVariant = source.TrimOrVariant;
        target.Year = source.Year;
        target.Price = source.Price;
        target.OriginalCurrencyCode = source.OriginalCurrencyCode;
        target.Mileage = source.Mileage;
        target.FuelType = source.FuelType;
        target.Transmission = source.Transmission;
        target.BodyType = source.BodyType;
        target.Location = source.Location;
        target.ImageUrl = source.ImageUrl;
        target.IsNew = source.IsNew;
        target.IsPublished = source.IsPublished;

        // The contact is the one field the seed does not rewrite in place: it fills a listing that has
        // none and never replaces a contact the listing already carries.
        target.PublicPhone ??= source.PublicPhone;
    }

    // The fictitious contacts the Development catalog offers: every value sits in the +1 202 555 01xx
    // range reserved for fictional numbers and mirrors its listing id. Listing 5 keeps no contact - the
    // published listing that supplies none, which every reader of the details contract must handle.
    private static List<SeedListing> CreateSeedCatalog()
    {
        return
        [
            new SeedListing(
                new VehicleListing
                {
                    Id = 1,
                    Make = "Tesla",
                    Model = "Model 3",
                    TrimOrVariant = "Long Range",
                    Year = 2023,
                    Price = 45000m,
                    OriginalCurrencyCode = "USD",
                    Mileage = 12000,
                    FuelType = FuelType.Electric,
                    Transmission = TransmissionType.Automatic,
                    BodyType = BodyType.Sedan,
                    Location = "Kyiv, Ukraine",
                    PublicPhone = "+1 202 555 0101",
                    ImageUrl = "/images/vehicles/tesla-model-3.svg",
                    IsNew = true,
                    IsPublished = true
                },
                [
                    "/images/vehicles/tesla-model-3.svg",
                    "/images/vehicles/tesla-model-3-2.svg",
                    "/images/vehicles/tesla-model-3-3.svg"
                ]),
            new SeedListing(
                new VehicleListing
                {
                    Id = 2,
                    Make = "BMW",
                    Model = "X5",
                    TrimOrVariant = "xDrive40i",
                    Year = 2022,
                    Price = 62000m,
                    OriginalCurrencyCode = "EUR",
                    Mileage = 25000,
                    FuelType = FuelType.Petrol,
                    Transmission = TransmissionType.Automatic,
                    BodyType = BodyType.SUV,
                    Location = "Lviv, Ukraine",
                    PublicPhone = "+1 202 555 0102",
                    ImageUrl = "/images/vehicles/bmw-x5.svg",
                    IsNew = false,
                    IsPublished = true
                },
                [
                    "/images/vehicles/bmw-x5.svg",
                    "/images/vehicles/bmw-x5-2.svg"
                ]),
            new SeedListing(
                new VehicleListing
                {
                    Id = 3,
                    Make = "Toyota",
                    Model = "RAV4",
                    TrimOrVariant = "Hybrid",
                    Year = 2023,
                    Price = 1520000m,
                    OriginalCurrencyCode = "UAH",
                    Mileage = 8000,
                    FuelType = FuelType.Hybrid,
                    Transmission = TransmissionType.Automatic,
                    BodyType = BodyType.SUV,
                    Location = "Odesa, Ukraine",
                    PublicPhone = "+1 202 555 0103",
                    ImageUrl = "/images/vehicles/toyota-rav4.svg",
                    IsNew = true,
                    IsPublished = true
                },
                ["/images/vehicles/toyota-rav4.svg"]),
            new SeedListing(
                new VehicleListing
                {
                    Id = 4,
                    Make = "Mercedes-Benz",
                    Model = "C-Class",
                    TrimOrVariant = "C 200",
                    Year = 2021,
                    Price = 42000m,
                    OriginalCurrencyCode = "EUR",
                    Mileage = 35000,
                    FuelType = FuelType.Petrol,
                    Transmission = TransmissionType.Automatic,
                    BodyType = BodyType.Sedan,
                    Location = "Dnipro, Ukraine",
                    PublicPhone = "+1 202 555 0104",
                    ImageUrl = "/images/vehicles/mercedes-c-class.svg",
                    IsNew = false,
                    IsPublished = true
                },
                ["/images/vehicles/mercedes-c-class.svg"]),
            // The published no-image state: no ordered photo and no legacy singleton, so every reader
            // has to fall back to the placeholder rather than invent a cover. It is also the published
            // listing that supplies no contact at all, so a details reader has to keep offering no
            // contact control for it.
            new SeedListing(
                new VehicleListing
                {
                    Id = 5,
                    Make = "Volkswagen",
                    Model = "Tiguan",
                    TrimOrVariant = "R-Line",
                    Year = 2022,
                    Price = 1390000m,
                    OriginalCurrencyCode = "UAH",
                    Mileage = 18000,
                    FuelType = FuelType.Diesel,
                    Transmission = TransmissionType.Automatic,
                    BodyType = BodyType.SUV,
                    Location = "Kharkiv, Ukraine",
                    PublicPhone = null,
                    ImageUrl = null,
                    IsNew = false,
                    IsPublished = true
                },
                []),
            new SeedListing(
                new VehicleListing
                {
                    Id = 6,
                    Make = "Audi",
                    Model = "Q5",
                    TrimOrVariant = "Premium Plus",
                    Year = 2023,
                    Price = 55000m,
                    OriginalCurrencyCode = "USD",
                    Mileage = 5000,
                    FuelType = FuelType.Petrol,
                    Transmission = TransmissionType.Automatic,
                    BodyType = BodyType.SUV,
                    Location = "Kyiv, Ukraine",
                    PublicPhone = "+1 202 555 0106",
                    ImageUrl = "/images/vehicles/audi-q5.svg",
                    IsNew = true,
                    IsPublished = true
                },
                [
                    "/images/vehicles/audi-q5.svg",
                    "/images/vehicles/audi-q5-2.svg",
                    "/images/vehicles/audi-q5-3.svg"
                ]),
            new SeedListing(
                new VehicleListing
                {
                    Id = 7,
                    Make = "Ford",
                    Model = "Mustang",
                    TrimOrVariant = "GT",
                    Year = 2022,
                    Price = 48000m,
                    OriginalCurrencyCode = "USD",
                    Mileage = 15000,
                    FuelType = FuelType.Petrol,
                    Transmission = TransmissionType.Manual,
                    BodyType = BodyType.Coupe,
                    Location = "Lviv, Ukraine",
                    PublicPhone = "+1 202 555 0107",
                    ImageUrl = "/images/vehicles/ford-mustang.svg",
                    IsNew = false,
                    IsPublished = true
                },
                ["/images/vehicles/ford-mustang.svg"]),
            new SeedListing(
                new VehicleListing
                {
                    Id = 8,
                    Make = "Honda",
                    Model = "CR-V",
                    TrimOrVariant = "EX-L",
                    Year = 2023,
                    Price = 36000m,
                    OriginalCurrencyCode = "USD",
                    Mileage = 6000,
                    FuelType = FuelType.Petrol,
                    Transmission = TransmissionType.Automatic,
                    BodyType = BodyType.SUV,
                    Location = "Odesa, Ukraine",
                    PublicPhone = "+1 202 555 0108",
                    ImageUrl = "/images/vehicles/honda-crv.svg",
                    IsNew = true,
                    IsPublished = true
                },
                ["/images/vehicles/honda-crv.svg"])
        ];
    }

    private sealed record SeedListing(VehicleListing Listing, IReadOnlyList<string> ImageUrls);
}
