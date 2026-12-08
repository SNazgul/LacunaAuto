using LacunaAuto.Core.Listings;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace LacunaAuto.Data.Persistence.Configurations;

internal sealed class VehicleListingImageEntityConfiguration : IEntityTypeConfiguration<VehicleListingImage>
{
    public void Configure(EntityTypeBuilder<VehicleListingImage> builder)
    {
        builder.ToTable(
            "listing_images",
            tableBuilder =>
            {
                // The only order a listing has is its own positions, so a position is 1-based and
                // every row carries a reference rather than image content. The reference rule is
                // case-insensitive on the scheme so an older value stored as HTTPS:// is accepted the
                // same way the upgrade's backfill accepts it.
                tableBuilder.HasCheckConstraint("ck_listing_images_position", "position >= 1");
                tableBuilder.HasCheckConstraint("ck_listing_images_url_reference", "url ~* '^(https?://|/)'");
            });

        builder.HasKey(image => image.Id);

        builder.Property(image => image.Id)
            .HasColumnName("id");

        builder.Property(image => image.ListingId)
            .HasColumnName("listing_id")
            .IsRequired();

        builder.Property(image => image.Position)
            .HasColumnName("position")
            .IsRequired();

        builder.Property(image => image.Url)
            .HasColumnName("url")
            .HasMaxLength(512)
            .IsRequired();

        builder.HasOne<VehicleListing>()
            .WithMany()
            .HasForeignKey(image => image.ListingId)
            .OnDelete(DeleteBehavior.Cascade);

        // The tie policy is a constraint, not a convention: two photos of one listing can never claim
        // the same position, so (position, id) is a total deterministic order for that listing and the
        // first row of that order is its cover.
        builder.HasIndex(image => new { image.ListingId, image.Position })
            .HasDatabaseName("ux_listing_images_listing_id_position")
            .IsUnique();
    }
}
