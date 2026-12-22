// Mount on the Jardins Outpost product page. product.id comes from storefront_products.
import React from "react";

export default function OutpostCheckout({ product, bossOrigin }) {
  const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  const ref = params.get("ref") || params.get("utm_content") || params.get("utm_campaign") || "";
  return (
    <form action={new URL("/api/outpost/checkout", bossOrigin).href} method="post">
      <input type="hidden" name="productId" value={product.id} />
      <input type="hidden" name="ref" value={/^[a-f0-9]{20}$/i.test(ref) ? ref : ""} />
      <label>
        Quantity{" "}
        <input
          type="number"
          name="quantity"
          min="1"
          max={Math.min(99, product.available)}
          defaultValue="1"
          required
        />
      </label>
      <label>
        Discount or referral code{" "}
        <input
          name="code"
          defaultValue={params.get("discount") || params.get("referral") || ""}
          maxLength="80"
          autoComplete="off"
        />
      </label>
      <button type="submit" disabled={!(product.available > 0)}>
        Continue to secure checkout
      </button>
    </form>
  );
}
