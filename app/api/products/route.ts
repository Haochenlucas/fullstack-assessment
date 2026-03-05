import { NextRequest, NextResponse } from "next/server";
import { productService } from "@/lib/products";

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;

  // Bug 8 fix: parseInt returns NaN for values like "abc", which silently
  // corrupts slice() calls. Clamp to sane bounds after validating.
  const parseIntParam = (
    raw: string | null,
    fallback: number,
    min: number,
    max: number,
  ): number => {
    if (raw === null) return fallback;
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(Math.max(n, min), max);
  };

  const filters = {
    category: searchParams.get("category") || undefined,
    subCategory: searchParams.get("subCategory") || undefined,
    search: searchParams.get("search") || undefined,
    limit: parseIntParam(searchParams.get("limit"), 20, 1, 100),
    offset: parseIntParam(
      searchParams.get("offset"),
      0,
      0,
      Number.MAX_SAFE_INTEGER,
    ),
  };

  const products = productService.getAll(filters);
  const total = productService.getTotalCount({
    category: filters.category,
    subCategory: filters.subCategory,
    search: filters.search,
  });

  return NextResponse.json({
    products,
    total,
    limit: filters.limit,
    offset: filters.offset,
  });
}
