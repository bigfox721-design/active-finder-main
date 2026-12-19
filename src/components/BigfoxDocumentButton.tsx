import { ExternalLink, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useBigfoxSignedUrl } from "@/hooks/useBigfoxSalesOrders";

/** Opens a private BigFox storage object through a server-signed URL. */
export function BigfoxDocumentButton({
  path,
  label = "Open",
  size = "sm",
}: {
  path: string | null;
  label?: string;
  size?: "sm" | "default";
}) {
  const { data: url, isLoading, error } = useBigfoxSignedUrl(path);

  if (!path) {
    return <span className="text-[11px] text-muted-foreground">No file</span>;
  }
  if (isLoading) {
    return (
      <Button size={size} variant="outline" disabled>
        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
        Link
      </Button>
    );
  }
  if (error || !url) {
    return <span className="text-[11px] text-muted-foreground">Link unavailable</span>;
  }
  return (
    <Button size={size} variant="outline" asChild>
      <a href={url} target="_blank" rel="noreferrer">
        <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
        {label}
      </a>
    </Button>
  );
}
