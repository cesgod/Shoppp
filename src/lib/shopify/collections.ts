import { assertNoUserErrors, shopifyGraphQL } from "./client";
import { createLogger } from "../logger";

const log = createLogger("shopify:collections");

/**
 * Collection lookup and creation.
 *
 * Imported products are filed into a collection so the storefront stays
 * navigable as the catalog grows. Lookup is by handle and creation happens only
 * on a miss, so re-importing into the same collection is idempotent.
 */

export const shopifyCollections = {
  async findByHandle(handle: string): Promise<{ id: string; title: string } | null> {
    const data = await shopifyGraphQL<{
      collectionByIdentifier: { id: string; title: string } | null;
    }>(
      /* GraphQL */ `
        query FindCollection($identifier: CollectionIdentifierInput!) {
          collectionByIdentifier(identifier: $identifier) {
            id
            title
          }
        }
      `,
      { operation: "collectionByIdentifier", variables: { identifier: { handle } }, estimatedCost: 5 },
    );
    return data.collectionByIdentifier;
  },

  async create(title: string, description?: string): Promise<{ id: string; title: string }> {
    const data = await shopifyGraphQL<{
      collectionCreate: {
        collection: { id: string; title: string } | null;
        userErrors: Array<{ field?: string[] | null; message: string }>;
      };
    }>(
      /* GraphQL */ `
        mutation CreateCollection($input: CollectionInput!) {
          collectionCreate(input: $input) {
            collection {
              id
              title
            }
            userErrors {
              field
              message
            }
          }
        }
      `,
      {
        operation: "collectionCreate",
        variables: { input: { title, ...(description ? { descriptionHtml: description } : {}) } },
        estimatedCost: 10,
      },
    );

    assertNoUserErrors("collectionCreate", data.collectionCreate.userErrors);
    const collection = data.collectionCreate.collection!;
    log.info("created collection", { id: collection.id, title });
    return collection;
  },

  /** Return the collection with this title, creating it if absent. */
  async ensure(title: string, description?: string): Promise<{ id: string; title: string }> {
    const handle = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

    const existing = await this.findByHandle(handle);
    if (existing) return existing;

    return this.create(title, description);
  },
};
