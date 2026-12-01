import { APP_NAME } from "@/lib/constants";
import { cn } from "@/lib/utils";

interface BrandLogoProps {
  className?: string;
  imageClassName?: string;
  compact?: boolean;
}

export default function BrandLogo({ className, imageClassName, compact = false }: BrandLogoProps) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span
        aria-hidden="true"
        className={cn(
          "grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary text-base font-extrabold text-primary-foreground",
          imageClassName,
        )}
      >
        E
      </span>
      {!compact && (
        <span className="font-extrabold tracking-tight text-foreground">{APP_NAME}</span>
      )}
    </span>
  );
}
