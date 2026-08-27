import { prisma, toJson } from "../db";
import { canTransition, isProductStatus, type ProductStatus } from "../enums";
import { createLogger } from "../logger";
import { NotFoundError, ValidationError } from "../errors";

const log = createLogger("pipeline:lifecycle");

/**
 * Product status transitions and the audit trail.
 *
 * Transitions run through `canTransition` so the pipeline cannot put a product
 * into a state its data does not support — most importantly, nothing reaches
 * LIVE without having been IMPORTED and CONNECTED_TO_CJ first, which is what
 * guarantees a live listing has a fulfilment mapping behind it.
 */

export async function recordEvent(
  productId: string,
  kind: string,
  message: string,
  level: "info" | "warning" | "error" = "info",
  data?: Record<string, unknown>,
): Promise<void> {
  await prisma.productEvent
    .create({
      data: { productId, kind, message, level, dataJson: data ? toJson(data) : null },
    })
    .catch((err) => log.warn("failed to record event", { productId, kind, error: String(err) }));
}

export interface StatusChange {
  changed: boolean;
  from: ProductStatus;
  to: ProductStatus;
  reason?: string;
}

/**
 * Move a product to a new status.
 *
 * `force` bypasses the transition table for operator-initiated changes made
 * from the UI, where the operator is the authority. Pipeline code never forces.
 */
export async function setStatus(
  productId: string,
  next: ProductStatus,
  note?: string,
  force = false,
): Promise<StatusChange> {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { status: true },
  });
  if (!product) throw new NotFoundError("Product");

  const current = isProductStatus(product.status) ? product.status : "DISCOVERED";

  if (current === next) {
    // Refresh the note without logging a spurious transition.
    if (note) await prisma.product.update({ where: { id: productId }, data: { statusNote: note } });
    return { changed: false, from: current, to: next };
  }

  if (!force && !canTransition(current, next)) {
    return {
      changed: false,
      from: current,
      to: next,
      reason: `A product cannot move from ${current} to ${next}.`,
    };
  }

  await prisma.product.update({
    where: { id: productId },
    data: { status: next, statusNote: note ?? null, statusChangedAt: new Date() },
  });

  await recordEvent(productId, "status_changed", `${current} → ${next}${note ? `: ${note}` : ""}`, "info", {
    from: current,
    to: next,
  });

  log.info("status changed", { productId, from: current, to: next });
  return { changed: true, from: current, to: next };
}

/** Validate a status string arriving from an API request. */
export function parseStatus(value: unknown): ProductStatus {
  if (typeof value !== "string" || !isProductStatus(value)) {
    throw new ValidationError(`"${String(value)}" is not a valid product status.`);
  }
  return value;
}
