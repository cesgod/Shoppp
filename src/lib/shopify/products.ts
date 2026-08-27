import { assertNoUserErrors, shopifyGraphQL, shopDomain } from "./client";
import { createLogger } from "../logger";
import { ProviderError } from "../errors";

const log = createLogger("shopify:products");

/**
 * Product operations against the Admin GraphQL API.
 *
 * `productSet` is used for creation because it applies the product, its
 * options, every variant, the media and the SEO fields in a single atomic
 * mutation. Building the same listing from productCreate +
 * productOptionsCreate + productVariantsBulkCreate + productCreateMedia leaves
 * a half-built product behind whenever a later step fails — which for a
 * fulfilment-linked listing is materially worse than failing outright.
 */

export interface ShopifyImageInput {
  url: string;
  alt: string;
}

export interface ShopifyVariantInput {
  /** Option name → value, e.g. { Color: "Black", Size: "M" }. */
  options: Record<string, string>;
  price: number;
  compareAtPrice?: number;
  sku: string;
  /** Supplier unit cost, stored on the inventory item for margin reporting. */
  unitCost?: number;
  weightGrams?: number;
  /** Image URL for this variant; must also appear in the product images. */
  imageUrl?: string;
}

export interface CreateProductInput {
  title: string;
  descriptionHtml: string;
  vendor?: string;
  productType?: string;
  tags: string[];
  seoTitle?: string;
  seoDescription?: string;
  /** Shopify taxonomy category GID, when one has been resolved. */
  categoryId?: string;
  status?: "ACTIVE" | "DRAFT";
  images: ShopifyImageInput[];
  variants: ShopifyVariantInput[];
  collectionIds?: string[];
  /** Extra metadata stored as metafields, e.g. the CJ product id. */
  metafields?: Array<{ namespace: string; key: string; value: string; type: string }>;
}

export interface CreatedProduct {
  id: string;
  handle: string;
  title: string;
  status: string;
  variants: Array<{
    id: string;
    sku: string | null;
    title: string;
    price: string;
    inventoryItemId: string | null;
  }>;
}

const PRODUCT_SET = /* GraphQL */ `
  mutation CreateResearchedProduct($input: ProductSetInput!, $synchronous: Boolean!) {
    productSet(input: $input, synchronous: $synchronous) {
      product {
        id
        handle
        title
        status
        variants(first: 100) {
          nodes {
            id
            sku
            title
            price
            inventoryItem {
              id
            }
          }
        }
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

/**
 * Derive the product's option axes from its variants.
 *
 * Shopify requires options to be declared with their full value set before
 * variants can reference them, and it caps a product at three options.
 */
export function deriveOptions(
  variants: ShopifyVariantInput[],
): Array<{ name: string; values: Array<{ name: string }> }> {
  const axes = new Map<string, Set<string>>();

  for (const variant of variants) {
    for (const [name, value] of Object.entries(variant.options)) {
      if (!value) continue;
      if (!axes.has(name)) axes.set(name, new Set());
      axes.get(name)!.add(value);
    }
  }

  // A product with no option axes still needs one; Shopify's default is "Title".
  if (axes.size === 0) {
    return [{ name: "Title", values: [{ name: "Default Title" }] }];
  }

  return [...axes.entries()]
    .slice(0, 3)
    .map(([name, values]) => ({ name, values: [...values].map((v) => ({ name: v })) }));
}

export const shopifyProducts = {
  /**
   * Create a fully-formed product: options, variants, media, SEO and tags.
   * Runs synchronously so the caller receives real variant IDs, which the CJ
   * mapping step needs immediately.
   */
  async create(input: CreateProductInput, onRequest?: () => void): Promise<CreatedProduct> {
    const options = deriveOptions(input.variants);
    const optionNames = options.map((o) => o.name);

    // Media must be declared on the product before a variant can reference it.
    const files = input.images.map((img) => ({
      originalSource: img.url,
      alt: img.alt.slice(0, 512),
      contentType: "IMAGE" as const,
    }));
    const knownImageUrls = new Set(input.images.map((i) => i.url));

    const variants = input.variants.map((variant, index) => {
      const optionValues = optionNames.map((name) => ({
        optionName: name,
        // Single-option products fall back to Shopify's default value.
        name: variant.options[name] ?? (name === "Title" ? "Default Title" : "Default"),
      }));

      return {
        optionValues,
        price: variant.price.toFixed(2),
        ...(variant.compareAtPrice ? { compareAtPrice: variant.compareAtPrice.toFixed(2) } : {}),
        sku: variant.sku,
        position: index + 1,
        // Stock is owned by the supplier, so Shopify tracks it and refuses
        // oversell. The sync job is what keeps the number truthful.
        inventoryPolicy: "DENY" as const,
        inventoryItem: {
          tracked: true,
          sku: variant.sku,
          ...(variant.unitCost !== undefined ? { cost: variant.unitCost.toFixed(2) } : {}),
          requiresShipping: true,
          ...(variant.weightGrams
            ? { measurement: { weight: { value: variant.weightGrams, unit: "GRAMS" as const } } }
            : {}),
        },
        ...(variant.imageUrl && knownImageUrls.has(variant.imageUrl)
          ? { file: { originalSource: variant.imageUrl, contentType: "IMAGE" as const, alt: input.title.slice(0, 512) } }
          : {}),
      };
    });

    const productInput = {
      title: input.title,
      descriptionHtml: input.descriptionHtml,
      ...(input.vendor ? { vendor: input.vendor } : {}),
      ...(input.productType ? { productType: input.productType } : {}),
      ...(input.categoryId ? { category: input.categoryId } : {}),
      tags: input.tags.slice(0, 250),
      // New listings start as drafts: nothing goes on sale before its CJ
      // fulfilment mapping exists and its stock has been synced.
      status: input.status ?? ("DRAFT" as const),
      seo: {
        ...(input.seoTitle ? { title: input.seoTitle.slice(0, 70) } : {}),
        ...(input.seoDescription ? { description: input.seoDescription.slice(0, 320) } : {}),
      },
      productOptions: options,
      files,
      variants,
      ...(input.collectionIds?.length ? { collections: input.collectionIds } : {}),
      ...(input.metafields?.length ? { metafields: input.metafields } : {}),
    };

    const data = await shopifyGraphQL<{
      productSet: {
        product: {
          id: string;
          handle: string;
          title: string;
          status: string;
          variants: { nodes: Array<{ id: string; sku: string | null; title: string; price: string; inventoryItem: { id: string } | null }> };
        } | null;
        userErrors: Array<{ field?: string[] | null; message: string; code?: string | null }>;
      };
    }>(PRODUCT_SET, {
      operation: "productSet",
      variables: { input: productInput, synchronous: true },
      // Media and variants dominate the cost of this mutation.
      estimatedCost: 20 + input.variants.length * 2 + input.images.length * 2,
      onRequest,
    });

    assertNoUserErrors("productSet", data.productSet.userErrors);

    const product = data.productSet.product;
    if (!product) {
      throw new ProviderError("Shopify", "productSet returned no product", { operation: "productSet" });
    }

    log.info("created product", { id: product.id, variants: product.variants.nodes.length });

    return {
      id: product.id,
      handle: product.handle,
      title: product.title,
      status: product.status,
      variants: product.variants.nodes.map((v) => ({
        id: v.id,
        sku: v.sku,
        title: v.title,
        price: v.price,
        inventoryItemId: v.inventoryItem?.id ?? null,
      })),
    };
  },

  /** Flip a product between DRAFT, ACTIVE and ARCHIVED. */
  async setStatus(productId: string, status: "ACTIVE" | "DRAFT" | "ARCHIVED"): Promise<void> {
    const data = await shopifyGraphQL<{
      productUpdate: { product: { id: string; status: string } | null; userErrors: Array<{ field?: string[] | null; message: string }> };
    }>(
      /* GraphQL */ `
        mutation SetProductStatus($product: ProductUpdateInput!) {
          productUpdate(product: $product) {
            product {
              id
              status
            }
            userErrors {
              field
              message
            }
          }
        }
      `,
      { operation: "productUpdate", variables: { product: { id: productId, status } }, estimatedCost: 10 },
    );
    assertNoUserErrors("productUpdate", data.productUpdate.userErrors);
  },

  /** Fetch a product's current variants, for reconciliation during sync. */
  async getVariants(productId: string): Promise<Array<{ id: string; sku: string | null; price: string; inventoryItemId: string | null; inventoryQuantity: number | null }>> {
    const data = await shopifyGraphQL<{
      product: {
        variants: {
          nodes: Array<{
            id: string;
            sku: string | null;
            price: string;
            inventoryQuantity: number | null;
            inventoryItem: { id: string } | null;
          }>;
        };
      } | null;
    }>(
      /* GraphQL */ `
        query ProductVariants($id: ID!) {
          product(id: $id) {
            variants(first: 100) {
              nodes {
                id
                sku
                price
                inventoryQuantity
                inventoryItem {
                  id
                }
              }
            }
          }
        }
      `,
      { operation: "productVariants", variables: { id: productId }, estimatedCost: 12 },
    );

    if (!data.product) return [];
    return data.product.variants.nodes.map((v) => ({
      id: v.id,
      sku: v.sku,
      price: v.price,
      inventoryItemId: v.inventoryItem?.id ?? null,
      inventoryQuantity: v.inventoryQuantity,
    }));
  },

  /** Update variant prices in bulk, used when supplier cost moves. */
  async updateVariantPrices(
    productId: string,
    updates: Array<{ variantId: string; price: number; compareAtPrice?: number }>,
  ): Promise<void> {
    if (updates.length === 0) return;

    const data = await shopifyGraphQL<{
      productVariantsBulkUpdate: {
        userErrors: Array<{ field?: string[] | null; message: string }>;
      };
    }>(
      /* GraphQL */ `
        mutation UpdateVariantPrices($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $productId, variants: $variants) {
            productVariants {
              id
              price
            }
            userErrors {
              field
              message
            }
          }
        }
      `,
      {
        operation: "productVariantsBulkUpdate",
        variables: {
          productId,
          variants: updates.map((u) => ({
            id: u.variantId,
            price: u.price.toFixed(2),
            ...(u.compareAtPrice ? { compareAtPrice: u.compareAtPrice.toFixed(2) } : {}),
          })),
        },
        estimatedCost: 10 + updates.length * 2,
      },
    );
    assertNoUserErrors("productVariantsBulkUpdate", data.productVariantsBulkUpdate.userErrors);
  },

  /** Shop context: currency, plan, and the primary fulfilment location. */
  async getShopContext(): Promise<{
    name: string;
    currencyCode: string;
    primaryLocationId: string | null;
    domain: string;
  }> {
    const data = await shopifyGraphQL<{
      shop: { name: string; currencyCode: string };
      locations: { nodes: Array<{ id: string; name: string; isActive: boolean; fulfillsOnlineOrders: boolean }> };
    }>(
      /* GraphQL */ `
        query ShopContext {
          shop {
            name
            currencyCode
          }
          locations(first: 20) {
            nodes {
              id
              name
              isActive
              fulfillsOnlineOrders
            }
          }
        }
      `,
      { operation: "shopContext", estimatedCost: 8 },
    );

    const usable = data.locations.nodes.filter((l) => l.isActive);
    const primary = usable.find((l) => l.fulfillsOnlineOrders) ?? usable[0] ?? null;

    return {
      name: data.shop.name,
      currencyCode: data.shop.currencyCode,
      primaryLocationId: primary?.id ?? null,
      domain: shopDomain(),
    };
  },
};
