import { useCallback, useMemo } from "react";

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

const usd = (value: unknown): number | null => {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
};

/**
 * USD-only money formatting for the session reader. Session2md has no usage
 * dashboard/currency setting, so the reader only needs the display helpers.
 */
export function useMoneyFormat() {
  const money = useCallback(
    (value: unknown, digits: number, fallback = "--") => {
      const number = usd(value);
      if (number === null) return fallback;
      return USD.format(Number(number.toFixed(digits)));
    },
    [],
  );

  const moneyCompact = useCallback((value: number) => {
    const number = usd(value);
    if (number === null) return "--";
    const abs = Math.abs(number);
    if (abs >= 1000) return `$${(number / 1000).toFixed(1)}k`;
    if (abs >= 1) return `$${number.toFixed(2)}`;
    if (abs >= 0.01) return `$${number.toFixed(3)}`;
    return `$${number.toFixed(4)}`;
  }, []);

  return useMemo(
    () => ({
      currency: "USD",
      rate: 1,
      money,
      moneyCompact,
      moneyShort: (value: unknown) => money(value, 2),
      moneyTick: (value: unknown) => money(value, 0),
      usdHint: () => undefined,
      moneyTitle: (value: unknown, digits: number) => money(value, digits),
    }),
    [money, moneyCompact],
  );
}
