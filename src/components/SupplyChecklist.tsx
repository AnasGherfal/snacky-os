"use client";
import { useState } from "react";
import { CreatePurchaseListButton } from "./CreatePurchaseListButton";
import type { RestockShoppingListItem } from "@/lib/restock-shopping-list";
export function SupplyChecklist({
  rows,
  ar,
  userId,
}: {
  rows: { item: RestockShoppingListItem; review: boolean }[];
  ar: boolean;
  userId: string;
}) {
  const [selected, set] = useState(
    () => new Set(rows.filter((r) => !r.review).map((r) => r.item.productId)),
  );
  const t = (en: string, arabic: string) => (ar ? arabic : en);
  const items = rows
    .filter((r) => selected.has(r.item.productId))
    .map((r) => r.item);
  return (
    <details className="border-t pt-3">
      <summary className="min-h-11 cursor-pointer font-semibold">
        {t("Prepare a shopping checklist", "تجهيز قائمة السوق")} ·{" "}
        {items.length}/{rows.length}
      </summary>
      <p>
        {t(
          "Select flagged items only after checking the count, route reservations and operator bags. Edit quantities in the next step. This creates a local checklist only.",
          "اختر الأصناف المعلّقة بعد التأكد من الجرد والحجوزات وعهدة المشغّل. عدّل الكميات في الخطوة التالية. هذه قائمة محلية فقط.",
        )}
      </p>
      {rows.map(({ item, review }) => (
        <label
          key={item.productId}
          className="flex min-h-11 items-center gap-2"
        >
          <input
            type="checkbox"
            checked={selected.has(item.productId)}
            onChange={(event) => {
              const checked = event.target.checked;
              set((previous) => {
                const next = new Set(previous);
                if (checked) next.add(item.productId);
                else next.delete(item.productId);
                return next;
              });
            }}
          />
          <span>
            {item.name} · {item.boxesQty} × {item.unitsPerBox}{" "}
            {review ? t("· Check stock first", "· راجع المخزون أولاً") : ""}
          </span>
        </label>
      ))}
      <CreatePurchaseListButton
        destination="review"
        userId={userId}
        items={items}
        label={t("Review selected boxes", "مراجعة الصناديق المختارة")}
      />
    </details>
  );
}
