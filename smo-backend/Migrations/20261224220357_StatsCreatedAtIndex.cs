using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace SMOBackend.Migrations;

/// <inheritdoc />
public partial class _20261224220357_StatsCreatedAtIndex : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        // IF NOT EXISTS: on a big table the index is better built beforehand with CREATE INDEX CONCURRENTLY
        // (not possible inside a migration's transaction), which then leaves nothing to do here
        migrationBuilder.Sql(
            "CREATE INDEX IF NOT EXISTS ix_stats_created_at ON stats USING brin (created_at);");

        // an index some databases got by hand, with the same columns as the primary key
        migrationBuilder.Sql("DROP INDEX IF EXISTS stats_grafana_index;");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "ix_stats_created_at",
            table: "stats");
    }
}
