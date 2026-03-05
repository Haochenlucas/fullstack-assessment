# StackShop — Bug Fix Submission

## Overview

This is a Next.js eCommerce demo with intentional bugs across UX, functionality,
performance, and security. I audited the application, fixed every issue I found,
and documented my reasoning below.

---

## Bugs Found & Fixed

### Bug 1 — Subcategories not filtered by selected category
**File:** `app/page.tsx`
**Severity:** Functional — broken feature

**Problem**
The subcategory fetch was `fetch('/api/subcategories')` with no query param.
The API at `app/api/subcategories/route.ts` already accepted a `?category=`
param, but because it was never sent, selecting "Tablets" showed subcategories
from every category in the catalogue.

**Fix**
```diff
- fetch(`/api/subcategories`)
+ fetch(`/api/subcategories?category=${encodeURIComponent(selectedCategory)}`)
```

**Why this approach**
The API was already correct — this was purely a missing argument on the call
site. `encodeURIComponent` prevents URL injection for category names with
special characters.

---

### Bug 2 — Product data serialised into the URL
**Files:** `app/page.tsx`, `app/product/page.tsx`
**Severity:** Design / minor security

**Problem**
Clicking a product navigated to `/product?product=<JSON.stringify(product)>`.
Three concrete issues:
1. URLs can exceed browser limits (~2 000 chars) for products with many images.
2. Every product attribute is visible and editable in the URL bar —
   a user could trivially forge data shown on the detail page.
3. The list-page `Product` interface omitted `featureBullets` and `retailerSku`,
   so the detail page would silently receive `undefined` for those fields even
   though the JSON happened to carry them at runtime.
4. The dedicated `/api/products/[sku]` route already existed and went unused.

**Fix — list page**
```diff
- href={{ pathname: '/product', query: { product: JSON.stringify(product) } }}
+ href={{ pathname: '/product', query: { sku: product.stacklineSku } }}
```

**Fix — detail page**
Read `?sku=` from the URL and fetch the canonical product record:
```ts
const sku = searchParams.get('sku');
// …
fetch(`/api/products/${encodeURIComponent(sku)}`)
```

**Why this approach**
Passing only the identifier and fetching server-side data is the standard REST
pattern. It keeps URLs short, prevents data tampering, and ensures the detail
page always reflects the authoritative record (including `featureBullets` and
`retailerSku` which the list type omitted).

---

### Bug 3 — No debounce on search input
**File:** `app/page.tsx`
**Severity:** Performance / UX

**Problem**
Every single keystroke triggered a full `GET /api/products?search=…` round trip.
Typing "laptop" fires 6 requests — only the last one matters.

**Fix**
Added a `debouncedSearch` state driven by a 300 ms `useEffect` timer:
```ts
useEffect(() => {
  const timer = setTimeout(() => setDebouncedSearch(search), 300);
  return () => clearTimeout(timer);
}, [search]);
```
The products `useEffect` now depends on `debouncedSearch` instead of `search`,
so the input remains responsive while fetches are throttled.

**Why this approach**
No new packages needed — plain `setTimeout`/`clearTimeout` inside `useEffect`
is idiomatic React. 300 ms is the commonly accepted threshold that feels
instant to users while eliminating intermediate requests.

---

### Bug 4 — Fetch errors leave the UI stuck on "Loading…"
**File:** `app/page.tsx`
**Severity:** Robustness / UX

**Problem**
The products `useEffect` called `setLoading(false)` only inside `.then()`.
A network failure or non-2xx response left `loading` as `true` forever, showing
"Loading products…" with no way for the user to understand or recover.

**Fix**
Added an `error` state, checked `res.ok`, and used `.finally()`:
```ts
fetch(...)
  .then((res) => {
    if (!res.ok) throw new Error(`Request failed: ${res.status}`);
    return res.json();
  })
  .then((data) => setProducts(data.products))
  .catch((err) => setError(err.message ?? 'Failed to load products'))
  .finally(() => setLoading(false));
```
The render tree shows the error message when `error` is set.

**Why this approach**
`finally` is the idiomatic guarantee that cleanup runs regardless of outcome.
Showing the error string gives users (and developers in production logs) enough
signal to understand what went wrong.

---

### Bug 5 — No way to clear individual Select filters
**File:** `app/page.tsx`
**Severity:** UX

**Problem**
Once a category was selected there was no item in the dropdown to go back to
"All Categories". The only option was the "Clear Filters" button which also
wiped the search text and subcategory selection simultaneously.

**Fix**
Added a sentinel `<SelectItem>` at the top of each `<Select>` that maps back to
`undefined` when chosen:
```tsx
const ALL_CATEGORIES = 'all-categories';
// …
<SelectItem value={ALL_CATEGORIES}>All Categories</SelectItem>
// in onValueChange:
setSelectedCategory(value === ALL_CATEGORIES ? undefined : value)
```

**Why this approach**
`shadcn/ui`'s `Select` requires every item to have a non-empty string value, so
we use a named sentinel constant rather than an empty string. The sentinel is
never sent to the API because the state is set to `undefined` before any fetch
is built.

---

### Bug 6 — Missing Suspense boundary for `useSearchParams`
**File:** `app/product/page.tsx`
**Severity:** Next.js build requirement

**Problem**
Next.js 14+ requires any component that calls `useSearchParams()` to be wrapped
in a `<Suspense>` boundary. Without it the production build may throw during
static generation and the page can show hydration mismatches in development.

**Fix**
Split the file into an outer `ProductPage` (the export) that provides the
boundary, and an inner `ProductDetail` that contains all the hook calls:
```tsx
export default function ProductPage() {
  return (
    <Suspense fallback={<LoadingState />}>
      <ProductDetail />
    </Suspense>
  );
}
```

**Why this approach**
This is the pattern recommended by the Next.js docs. The outer shell is a
server-renderable component; only `ProductDetail` opts into client-side
search-param reading. The fallback is shown during SSR and while hydration
resolves.

---

### Bug 7 — Stale boilerplate page metadata
**File:** `app/layout.tsx`
**Severity:** Minor / polish

**Problem**
`<title>` was "Create Next App" and `<meta name="description">` was "Generated
by create next app" — the default values from `create-next-app`.

**Fix**
```diff
- title: "Create Next App",
- description: "Generated by create next app",
+ title: "StackShop",
+ description: "Browse and search products in the StackShop catalogue",
```

---

### Bug 8 — No input validation on API query params
**File:** `app/api/products/route.ts`
**Severity:** Robustness / security

**Problem**
```ts
limit: parseInt(searchParams.get('limit')!)
```
`parseInt('abc', 10)` returns `NaN`. `NaN` then propagates into
`Array.prototype.slice(0, NaN)` which treats `NaN` as `0` and returns an empty
array — so `GET /api/products?limit=abc` silently returns zero products instead
of the expected 20.

**Fix**
Added a `parseIntParam` helper that validates, falls back to a default, and
clamps to safe bounds:
```ts
const parseIntParam = (raw, fallback, min, max) => {
  if (raw === null) return fallback;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
};

limit: parseIntParam(searchParams.get('limit'), 20, 1, 100),
offset: parseIntParam(searchParams.get('offset'), 0, 0, Number.MAX_SAFE_INTEGER),
```

**Why this approach**
`Number.isFinite` rejects `NaN` and `Infinity` in one check. Clamping the limit
to 1–100 prevents both the zero-result footgun and potential denial-of-service
via `?limit=999999`.

---

## Summary Table

| # | Area | File | Severity |
|---|------|------|----------|
| 1 | Subcategory filter broken | `app/page.tsx` | Functional |
| 2 | Product data in URL | `app/page.tsx`, `app/product/page.tsx` | Design |
| 3 | No search debounce | `app/page.tsx` | Performance |
| 4 | Fetch errors hide loading | `app/page.tsx` | Robustness |
| 5 | Can't clear individual Select | `app/page.tsx` | UX |
| 6 | Missing Suspense boundary | `app/product/page.tsx` | Next.js requirement |
| 7 | Stale page metadata | `app/layout.tsx` | Polish |
| 8 | Unvalidated API query params | `app/api/products/route.ts` | Robustness |

---

## Getting Started

```bash
yarn install
yarn dev
```

Then open [http://localhost:3000](http://localhost:3000).

To verify the build (confirms the Suspense fix):

```bash
yarn build
```
