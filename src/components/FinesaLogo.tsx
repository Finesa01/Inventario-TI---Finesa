import { cn } from "@/lib/utils";
import dashboardLight from "@/assets/finesa-dashboard-light.png";
import dashboardDark from "@/assets/finesa-dashboard-dark.png";

/** Usa el tema aplicado al documento, también antes de la hidratación. */
export function FinesaLogo({
  className,
  alt = "Finesa",
  variant = "full",
}: {
  className?: string;
  alt?: string;
  variant?: "full" | "dashboard";
}) {
  const dashboard = variant === "dashboard";
  return (
    <span
      className={cn(
        "block max-w-full shrink-0",
        dashboard && "relative aspect-[3.3/1] overflow-hidden",
        className,
      )}
    >
      <img
        src={dashboard ? dashboardLight : "/logo-finesa-light.png"}
        alt={alt}
        width={dashboard ? 902 : 1024}
        height={dashboard ? 462 : 292}
        className={cn(
          "block h-auto w-full object-contain dark:hidden",
          dashboard && "absolute top-1/2 -translate-y-1/2",
        )}
      />
      <img
        src={dashboard ? dashboardDark : "/logo-finesa-dark.png"}
        alt={alt}
        width={dashboard ? 887 : 1024}
        height={dashboard ? 462 : 292}
        className={cn(
          "hidden h-auto w-full object-contain dark:block",
          dashboard && "absolute top-1/2 -translate-y-1/2",
        )}
      />
    </span>
  );
}
