using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace LacunaAuto.Data.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddListingImages : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "listing_images",
                columns: table => new
                {
                    id = table.Column<int>(type: "integer", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityByDefaultColumn),
                    listing_id = table.Column<int>(type: "integer", nullable: false),
                    position = table.Column<int>(type: "integer", nullable: false),
                    url = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_listing_images", x => x.id);
                    table.CheckConstraint("ck_listing_images_position", "position >= 1");
                    table.CheckConstraint("ck_listing_images_url_reference", "url ~* '^(https?://|/)'");
                    table.ForeignKey(
                        name: "FK_listing_images_vehicle_listings_listing_id",
                        column: x => x.listing_id,
                        principalTable: "vehicle_listings",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "ux_listing_images_listing_id_position",
                table: "listing_images",
                columns: new[] { "listing_id", "position" },
                unique: true);

            // Upgrade carries the existing singleton forward instead of discarding it: every listing
            // whose stored reference the new column can actually accept keeps it as position 1, so the
            // ordered gallery starts with the picture the old rows and old callers already showed.
            // vehicle_listings.image_url was a plain nullable column, so it can also hold an empty or
            // whitespace-only value or something that is not a reference at all. Those values are copied
            // with the exact same acceptance rule the new column enforces (ck_listing_images_url_reference
            // with ~*), so this insert can never contradict the constraint it follows. A value that does
            // not qualify stays exactly where it was, untouched in image_url: the upgrade still completes,
            // the row keeps the reference it has always carried, and the card and the gallery keep
            // reading it as their fallback instead of silently losing it.
            migrationBuilder.Sql(
                """
                INSERT INTO listing_images (listing_id, position, url)
                SELECT l.id, 1, l.image_url
                FROM vehicle_listings AS l
                WHERE l.image_url IS NOT NULL AND l.image_url ~* '^(https?://|/)';
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // vehicle_listings.image_url was never altered by Up, so a rollback keeps every old row's
            // own photo and every pre-gallery reader keeps working. Only photos beyond the first are
            // lost, because the ordered table is the only place they existed.
            migrationBuilder.DropTable(
                name: "listing_images");
        }
    }
}
