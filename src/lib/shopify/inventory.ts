import { assertNoUserErrors, shopifyGraphQL } from "./client";
import { createLogger } from "../logger";

const log = createLogger("shopify:inventory");

/**
 * Inventory operations.
 *
 * The store never holds real stock — CJ does — so Shopify's quantities are a
 * mirror of the supplier's. Keeping that mirror honest is what prevents selling
 * something CJ can no longer ship.
 */

export const shopifyInventory = {
  /**
   * Set absolute on-hand quantities at a location.
   *
   * `on_hand` is used rather than `available` because we are asserting what the
   * supplier holds, not applying a delta to a local count. `ignoreCompareQuantity`
   * is set since the supplier is the source of truth and a concurrent local
   * change should not block the correction.
   */
  async setQuantities(
    locationId: string,
    items: Array<{ inventoryItemId: string; quantity: number }>,
    reason = "correction",
  ): Promise<void> {
    if (items.length === 0) return;

    // Shopify caps a single set at 250 quantities.
    for (let i = 0; i < items.length; i += 250) {
      const chunk = items.slice(i, i + 250);

      const data = await shopifyGraphQL<{
        inventorySetQuantities: {
          inventoryAdjustmentGroup: { createdAt: string; reason: string } | null;
          userErrors: Array<{ field?: string[] | null; message: string; code?: string | null }>;
        };
      }>(
        /* GraphQL */ `
          mutation SyncSupplierStock($input: InventorySetQuantitiesInput!) {
            inventorySetQuantities(input: $input) {
              inventoryAdjustmentGroup {
                createdAt
                reason
              }
              userErrors {
                field
                message
                code
              }
            }
          }
        `,
        {
          operation: "inventorySetQuantities",
          variables: {
            input: {
              name: "on_hand",
              reason,
              ignoreCompareQuantity: true,
              quantities: chunk.map((item) => ({
                inventoryItemId: item.inventoryItemId,
                locationId,
                quantity: Math.max(0, Math.trunc(item.quantity)),
              })),
            },
          },
          estimatedCost: 10 + chunk.length,
        },
      );

      assertNoUserErrors("inventorySetQuantities", data.inventorySetQuantities.userErrors);
      log.info("synced stock levels", { count: chunk.length, locationId });
    }
  },

  /**
   * Make an inventory item stockable at a location.
   *
   * A newly created variant is not automatically stocked everywhere, and
   * setting a quantity at a location where the item is not stocked fails. This
   * runs first during import.
   */
  async activateAtLocation(inventoryItemId: string, locationId: string): Promise<void> {
    const data = await shopifyGraphQL<{
      inventoryActivate: {
        inventoryLevel: { id: string } | null;
        userErrors: Array<{ field?: string[] | null; message: string }>;
      };
    }>(
      /* GraphQL */ `
        mutation ActivateInventory($inventoryItemId: ID!, $locationId: ID!) {
          inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId) {
            inventoryLevel {
              id
            }
            userErrors {
              field
              message
            }
          }
        }
      `,
      {
        operation: "inventoryActivate",
        variables: { inventoryItemId, locationId },
        estimatedCost: 10,
      },
    );
    assertNoUserErrors("inventoryActivate", data.inventoryActivate.userErrors);
  },
};
