using System.Net;
using System.Text.Json;
using LacunaAuto.Core.Listings;
using LacunaAuto.Data.Initialization;
using LacunaAuto.Data.Persistence;
using LacunaAuto.Data.Persistence.Migrations;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Migrations.Operations;
using Microsoft.Extensions.DependencyInjection;

namespace LacunaAuto.Api.Test;

// Task 28 - ordered listing photos. These cases prove that the store keeps one ordered reference per
// photo, that the public contract exposes a published listing's photos in that listing's own order,
// that a card and a details screen agree on the cover, that the retained singleton reference still
// serves a listing with no ordered photos, that an unpublished listing's photos are never read, and
// what the migration does to existing singletons on the way up and on the way back.
// The host-backed cases share the same ListingsApiHost collection as
// PublicListingsEndpointTests: one in-process API host at a time.
[Collection("ListingsApiHost")]
public sealed class ListingImageGalleryTests
{
    // The one rule that decides whether a stored value counts as a photo reference: a case-insensitive
    // absolute HTTP(S) URL or a site-relative path. The column constraint, the upgrade's backfill, and
    // the model must all state the same rule, because a backfill that admits more than the constraint
    // accepts turns an ordinary upgrade into a constraint violation.
    private const string _urlAcceptancePredicate = "~* '^(https?://|/)'";

    [Fact]
    public async Task Details_ShouldExposePublishedListingPhotosInTheirOwnOrder()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await SeedAsync(
            factory,
            [CreateListing(7, true, "Order", "Probe")],
            [
                CreateImage(7, 3, "https://cdn.example/order-third.jpg"),
                CreateImage(7, 1, "/images/order-first.svg"),
                CreateImage(7, 2, "https://cdn.example/order-second.jpg")
            ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var document = JsonDocument.Parse(await client.GetStringAsync("/api/listings/7", cancellationToken));

        var images = document.RootElement.GetProperty("images").EnumerateArray().ToList();
        Assert.Equal([1, 2, 3], images.Select(image => image.GetProperty("position").GetInt32()));
        Assert.Equal(
            ["/images/order-first.svg", "https://cdn.example/order-second.jpg", "https://cdn.example/order-third.jpg"],
            images.Select(image => image.GetProperty("url").GetString()));
    }

    [Fact]
    public async Task Details_CoverShouldBeTheFirstOrderedPhotoRatherThanTheStoredSingleton()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await SeedAsync(
            factory,
            [CreateListing(8, true, "Cover", "Probe", imageUrl: "/images/legacy-singleton.svg")],
            [
                CreateImage(8, 1, "https://cdn.example/ordered-cover.jpg"),
                CreateImage(8, 2, "https://cdn.example/ordered-second.jpg")
            ],
            cancellationToken);

        using var client = factory.CreateClient();
        using var detail = JsonDocument.Parse(await client.GetStringAsync("/api/listings/8", cancellationToken));

        // The card field and the first ordered photo are the same reference, so the same listing cannot
        // show one picture on a card and another one at its top of its details screen.
        var firstImage = detail.RootElement.GetProperty("images").EnumerateArray().First();
        Assert.Equal("https://cdn.example/ordered-cover.jpg", detail.RootElement.GetProperty("imageUrl").GetString());
        Assert.Equal(detail.RootElement.GetProperty("imageUrl").GetString(), firstImage.GetProperty("url").GetString());
        Assert.Equal(1, firstImage.GetProperty("position").GetInt32());
    }

    [Fact]
    public async Task Cards_ShouldUseTheCoverAndFallBackToTheSingletonReference()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await SeedAsync(
            factory,
            [
                // Ordered photos exist, so the cover comes from them and not from the older value.
                CreateListing(11, true, "Ordered", "Cover", imageUrl: "/images/legacy-11.svg"),
                // No ordered photos at all: a row written before this change, or a database rolled back
                // below it, keeps showing the photo it always had.
                CreateListing(12, true, "Singleton", "Cover", imageUrl: "/images/legacy-12.svg"),
                // Neither ordered photos nor a singleton: the published no-image state.
                CreateListing(13, true, "No", "Cover", imageUrl: null)
            ],
            [CreateImage(11, 1, "/images/ordered-11-cover.svg"), CreateImage(11, 2, "/images/ordered-11-second.svg")],
            cancellationToken);

        using var client = factory.CreateClient();

        var coverByListingId = await ReadCardImagesAsync(client, "/api/listings", cancellationToken);
        Assert.Equal("/images/ordered-11-cover.svg", coverByListingId[11]);
        Assert.Equal("/images/legacy-12.svg", coverByListingId[12]);
        Assert.Null(coverByListingId[13]);

        var pagedCoverByListingId = await ReadCardImagesAsync(client, "/api/listings/page?page=1&pageSize=8", cancellationToken);
        Assert.Equal(coverByListingId, pagedCoverByListingId);
    }

    [Fact]
    public async Task PublicRoutes_ShouldNeverReadPhotosOfAnUnpublishedListing()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var factory = new ListingsApiFactory();
        await SeedAsync(
            factory,
            [
                CreateListing(14, false, "Hidden", "Gallery"),
                CreateListing(15, true, "Visible", "Gallery")
            ],
            [
                CreateImage(14, 1, "https://cdn.example/hidden-cover.jpg"),
                CreateImage(14, 2, "https://cdn.example/hidden-second.jpg"),
                CreateImage(15, 1, "https://cdn.example/visible-cover.jpg")
            ],
            cancellationToken);

        using var client = factory.CreateClient();

        using var hiddenResponse = await client.GetAsync("/api/listings/14", cancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, hiddenResponse.StatusCode);

        var hiddenImageUrls = new[] { "https://cdn.example/hidden-cover.jpg", "https://cdn.example/hidden-second.jpg" };
        foreach (var route in new[] { "/api/listings", "/api/listings/page?page=1&pageSize=8" })
        {
            var coverByListingId = await ReadCardImagesAsync(client, route, cancellationToken);
            Assert.Equal([15], coverByListingId.Keys);
            foreach (var hiddenImageUrl in hiddenImageUrls)
            {
                Assert.DoesNotContain(hiddenImageUrl, coverByListingId.Values);
            }
        }

        using var visibleDocument = JsonDocument.Parse(await client.GetStringAsync("/api/listings/15", cancellationToken));
        var visibleImages = visibleDocument.RootElement.GetProperty("images").EnumerateArray()
            .Select(image => image.GetProperty("url").GetString())
            .ToList();
        Assert.Equal(["https://cdn.example/visible-cover.jpg"], visibleImages);
    }

    [Fact]
    public async Task DevelopmentSeeder_ShouldGiveSeveralPublishedListingsMultiplePhotosAndOneNone()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var dbContext = CreateContext("task28-seed-shape");

        await DevelopmentListingsSeeder.SeedAsync(dbContext, cancellationToken);

        var seedListings = await dbContext.Listings.OrderBy(listing => listing.Id).ToListAsync(cancellationToken);
        Assert.Equal([1, 2, 3, 4, 5, 6, 7, 8], seedListings.Select(listing => listing.Id));
        Assert.True(seedListings.All(listing => listing.IsPublished), "every Development seed listing stays published");

        var photosByListingId = (await dbContext.ListingImages.ToListAsync(cancellationToken))
            .GroupBy(image => image.ListingId)
            .ToDictionary(group => group.Key, group => group.OrderBy(image => image.Position).ToList());

        // Several published listings carry multiple distinct photos ...
        Assert.Equal([3, 2, 1, 1, 0, 3, 1, 1], seedListings.Select(listing => photosByListingId.TryGetValue(listing.Id, out var images) ? images.Count : 0));
        foreach (var images in photosByListingId.Values)
        {
            Assert.Equal(Enumerable.Range(1, images.Count), images.Select(image => image.Position));
            Assert.Equal(images.Count, images.Select(image => image.Url).Distinct().Count());
            Assert.All(images, image => Assert.Matches(@"^(https?://|/)", image.Url));
        }

        // ... and at least one published listing exercises the no-image state in both shapes.
        var noImageListing = Assert.Single(seedListings, listing => !photosByListingId.ContainsKey(listing.Id));
        Assert.Equal(5, noImageListing.Id);
        Assert.Null(noImageListing.ImageUrl);

        // The retained singleton mirrors the cover so an old reader sees the same first photo.
        foreach (var listing in seedListings)
        {
            var expectedCover = photosByListingId.TryGetValue(listing.Id, out var images) && images.Count > 0
                ? images[0].Url
                : null;
            Assert.Equal(expectedCover, listing.ImageUrl);
        }
    }

    [Fact]
    public async Task DevelopmentSeeder_ShouldStayIdempotentAndReconcileExistingPhotos()
    {
        var cancellationToken = TestContext.Current.CancellationToken;
        await using var dbContext = CreateContext("task28-seed-idempotency");

        // A row that already exists from an earlier seed run, including a photo the current seed no
        // longer wants, must be reconciled rather than duplicated or orphaned.
        dbContext.Listings.Add(new VehicleListing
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
            ImageUrl = "/images/vehicles/vw-tiguan.svg",
            IsNew = false,
            IsPublished = true
        });
        dbContext.ListingImages.Add(new VehicleListingImage
        {
            ListingId = 5,
            Position = 1,
            Url = "/images/vehicles/vw-tiguan.svg"
        });
        await dbContext.SaveChangesAsync(cancellationToken);

        await DevelopmentListingsSeeder.SeedAsync(dbContext, cancellationToken);
        var firstRun = await dbContext.ListingImages.OrderBy(image => image.ListingId).ThenBy(image => image.Position).ToListAsync(cancellationToken);

        await DevelopmentListingsSeeder.SeedAsync(dbContext, cancellationToken);
        var secondRun = await dbContext.ListingImages.OrderBy(image => image.ListingId).ThenBy(image => image.Position).ToListAsync(cancellationToken);

        Assert.Equal(12, firstRun.Count);
        Assert.Equal(firstRun.Count, secondRun.Count);
        Assert.Equal(
            firstRun.Select(image => (image.ListingId, image.Position, image.Url)),
            secondRun.Select(image => (image.ListingId, image.Position, image.Url)));

        // The seed owns its listings' photos, so the photo the current seed no longer asks for is gone
        // and the listing's own singleton follows it to null.
        Assert.DoesNotContain(secondRun, image => image.ListingId == 5);
        var tiguan = await dbContext.Listings.SingleAsync(listing => listing.Id == 5, cancellationToken);
        Assert.Null(tiguan.ImageUrl);
        Assert.Equal("Tiguan", tiguan.Model);

        // Nothing outside the seed's own ids is touched, and the seed's own no-photo listing has no row.
        Assert.Equal([1, 2, 3, 4, 6, 7, 8], secondRun.Select(image => image.ListingId).Distinct().OrderBy(id => id));
    }

    [Fact]
    public void AddListingImagesMigration_ShouldAddOnlyThePhotoTableAndCarryTheSingletonForward()
    {
        var upOperations = RecordMigrationOperations(recorder => recorder.RecordUp());
        var downOperations = RecordMigrationOperations(recorder => recorder.RecordDown());

        // The change is additive: a new table plus its unique order constraint, and nothing at all that
        // rewrites or drops a vehicle_listings column. An older database therefore applies it cleanly.
        var createdTable = Assert.Single(upOperations.OfType<CreateTableOperation>());
        Assert.Equal("listing_images", createdTable.Name);
        Assert.Equal(["id", "listing_id", "position", "url"], createdTable.Columns.Select(column => column.Name));
        Assert.NotNull(createdTable.Columns.Single(column => column.Name == "url").MaxLength);
        Assert.Contains(createdTable.CheckConstraints, constraint => constraint.Name == "ck_listing_images_position");
        var urlConstraint = Assert.Single(
            createdTable.CheckConstraints,
            constraint => constraint.Name == "ck_listing_images_url_reference");
        Assert.Contains(_urlAcceptancePredicate, urlConstraint.Sql, StringComparison.Ordinal);

        // A photo row cannot outlive its listing, so the store cannot keep orphaned references.
        var foreignKey = Assert.Single(createdTable.ForeignKeys);
        Assert.Equal("vehicle_listings", foreignKey.PrincipalTable);
        Assert.Equal(["listing_id"], foreignKey.Columns);
        Assert.Equal(ReferentialAction.Cascade, foreignKey.OnDelete);

        var createdIndex = Assert.Single(upOperations.OfType<CreateIndexOperation>());
        Assert.Equal("listing_images", createdIndex.Table);
        Assert.Equal("ux_listing_images_listing_id_position", createdIndex.Name);
        Assert.Equal(["listing_id", "position"], createdIndex.Columns);
        Assert.True(createdIndex.IsUnique);

        // The upgrade carries the existing singleton forward as position 1, but only for a value the new
        // column would itself accept. vehicle_listings.image_url was a plain nullable string, so an older
        // row can hold an empty string, whitespace, or something that is not a reference at all. The
        // backfill runs the very same acceptance predicate as ck_listing_images_url_reference, so it can
        // never insert a value the constraint it follows would reject, and the upgrade completes with
        // those values left exactly where they were.
        var backfill = Assert.Single(upOperations.OfType<SqlOperation>());
        Assert.Contains("INSERT INTO listing_images (listing_id, position, url)", backfill.Sql, StringComparison.Ordinal);
        Assert.Contains("SELECT l.id, 1, l.image_url", backfill.Sql, StringComparison.Ordinal);
        Assert.Contains($"WHERE l.image_url IS NOT NULL AND l.image_url {_urlAcceptancePredicate}", backfill.Sql, StringComparison.Ordinal);
        Assert.DoesNotContain("WHERE l.image_url IS NOT NULL;", backfill.Sql, StringComparison.Ordinal);

        Assert.Empty(upOperations.OfType<AddColumnOperation>());
        Assert.Empty(upOperations.OfType<AlterColumnOperation>());
        Assert.Empty(upOperations.OfType<DropColumnOperation>());
        Assert.Empty(upOperations.OfType<DropTableOperation>());
        Assert.DoesNotContain(upOperations, operation => ReferencedListingTable(operation));

        // The rollback drops only the photo table. vehicle_listings.image_url was never altered, so an
        // old row keeps its own photo and every pre-gallery reader keeps working after a downgrade.
        var droppedTable = Assert.Single(downOperations);
        Assert.IsType<DropTableOperation>(droppedTable);
        Assert.Equal("listing_images", ((DropTableOperation)droppedTable).Name);
    }

    private static async Task<Dictionary<int, string?>> ReadCardImagesAsync(HttpClient client, string route, CancellationToken cancellationToken)
    {
        using var document = JsonDocument.Parse(await client.GetStringAsync(route, cancellationToken));
        var items = route.Contains("/page") ? document.RootElement.GetProperty("items") : document.RootElement;

        return items.EnumerateArray().ToDictionary(
            item => item.GetProperty("id").GetInt32(),
            item => item.GetProperty("imageUrl").ValueKind == JsonValueKind.Null
                ? null
                : item.GetProperty("imageUrl").GetString());
    }

    private static async Task SeedAsync(
        ListingsApiFactory factory,
        IEnumerable<VehicleListing> listings,
        IEnumerable<VehicleListingImage> images,
        CancellationToken cancellationToken)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<LacunaAutoDbContext>();

        await dbContext.Database.EnsureDeletedAsync(cancellationToken);
        await dbContext.Database.EnsureCreatedAsync(cancellationToken);

        dbContext.Listings.AddRange(listings);
        dbContext.ListingImages.AddRange(images);
        await dbContext.SaveChangesAsync(cancellationToken);
    }

    private static LacunaAutoDbContext CreateContext(string databaseName)
    {
        return new LacunaAutoDbContext(
            new DbContextOptionsBuilder<LacunaAutoDbContext>()
                .UseInMemoryDatabase(databaseName)
                .Options);
    }

    // Replaying the migration's own Up/Down into a MigrationBuilder records exactly the operations it
    // would run. No database is involved, and nothing here opens a connection.
    private static IReadOnlyList<MigrationOperation> RecordMigrationOperations(
        Func<ListingImagesMigrationRecorder, IReadOnlyList<MigrationOperation>> record)
    {
        return record(new ListingImagesMigrationRecorder());
    }

    private sealed class ListingImagesMigrationRecorder : AddListingImages
    {
        public IReadOnlyList<MigrationOperation> RecordUp()
        {
            var builder = new MigrationBuilder("Npgsql");
            Up(builder);
            return builder.Operations;
        }

        public IReadOnlyList<MigrationOperation> RecordDown()
        {
            var builder = new MigrationBuilder("Npgsql");
            Down(builder);
            return builder.Operations;
        }
    }

    private static bool ReferencedListingTable(MigrationOperation operation)
    {
        return operation switch
        {
            AddColumnOperation addColumn => addColumn.Table == "vehicle_listings",
            AlterColumnOperation alterColumn => alterColumn.Table == "vehicle_listings",
            DropColumnOperation dropColumn => dropColumn.Table == "vehicle_listings",
            RenameTableOperation renameTable => renameTable.Name == "vehicle_listings",
            _ => false
        };
    }

    private static VehicleListing CreateListing(
        int id,
        bool isPublished,
        string make,
        string model,
        string? imageUrl = "/images/vehicles/default.svg")
    {
        return new VehicleListing
        {
            Id = id,
            Make = make,
            Model = model,
            TrimOrVariant = "Base",
            Year = 2023,
            Price = 10000m,
            OriginalCurrencyCode = "USD",
            Mileage = 1000,
            FuelType = FuelType.Petrol,
            Transmission = TransmissionType.Automatic,
            Location = "Kyiv, Ukraine",
            ImageUrl = imageUrl,
            IsNew = false,
            IsPublished = isPublished
        };
    }

    private static VehicleListingImage CreateImage(int listingId, int position, string url)
    {
        return new VehicleListingImage
        {
            ListingId = listingId,
            Position = position,
            Url = url
        };
    }
}
