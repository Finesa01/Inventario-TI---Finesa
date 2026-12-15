import { cn } from "@/lib/utils";

/** Usa el tema aplicado al documento, también antes de la hidratación. */
export function FinesaLogo({ className, alt = "Finesa" }: { className?: string; alt?: string }) {
  return (
    <span className={cn("block max-w-full shrink-0", className)}>
      <img
        src="/logo-finesa-light.png"
        alt={alt}
        width={1024}
        height={292}
        className="block h-auto w-full object-contain dark:hidden"
      />
      <img
        src="/logo-finesa-dark.png"
        alt={alt}
        width={1024}
        height={292}
        className="hidden h-auto w-full object-contain dark:block"
      />
    </span>
  );
}
