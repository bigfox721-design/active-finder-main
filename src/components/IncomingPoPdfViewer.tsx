import { useEffect, useMemo, useState } from "react";
import { Download, ExternalLink, FileText, Loader2, Pencil, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useIncomingSignedUrl } from "@/hooks/useIncomingProductionOrders";
import type { IncomingOrderDocument } from "@/lib/incoming-po";

type Props = {
  documents: IncomingOrderDocument[];
  title?: string;
  emptyMessage?: string;
  hint?: string;
  documentsLoading?: boolean;
  documentsError?: string | null;
  onEdit?: () => void;
  editLabel?: string;
  editBusy?: boolean;
  /**
   * When false the card header exposes only the "Private" badge. The dedicated
   * PDF page renders its own role-aware View / Edit / Delete / Download actions.
   */
  showHeaderActions?: boolean;
};

export function IncomingPoPdfViewer({
  documents,
  title = "Original customer PDF",
  emptyMessage = "No PDF is registered for this draft yet.",
  hint,
  documentsLoading = false,
  documentsError = null,
  onEdit,
  editLabel = "Edit",
  editBusy = false,
  showHeaderActions = true,
}: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    if (!documents.length) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !documents.some((d) => d.id === selectedId)) {
      setSelectedId(documents[0].id);
    }
  }, [documents, selectedId]);

  const selected = useMemo(
    () => documents.find((d) => d.id === selectedId) ?? documents[0] ?? null,
    [documents, selectedId],
  );

  const {
    data: signedUrl,
    isLoading,
    error,
  } = useIncomingSignedUrl(selected?.storage_path ?? null);

  return (
    <Card className="glass">
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="flex items-center gap-2 text-base">
          <FileText className="h-4 w-4 text-primary" />
          {title}
        </CardTitle>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="gap-1 text-[10px]">
            <ShieldCheck className="h-3 w-3" />
            Private
          </Badge>
          {showHeaderActions && (
            <>
              {onEdit && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={onEdit}
                  disabled={editBusy}
                  title={editLabel}
                >
                  {editBusy ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Pencil className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {editLabel}
                </Button>
              )}
              {signedUrl && (
                <>
                  <Button variant="outline" size="sm" asChild>
                    <a href={signedUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                      Open
                    </a>
                  </Button>
                  <Button variant="outline" size="sm" asChild>
                    <a href={signedUrl} download={selected?.file_name ?? "production-order.pdf"}>
                      <Download className="mr-1.5 h-3.5 w-3.5" />
                      Download
                    </a>
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {hint && (
          <p className="rounded-lg border border-border/70 bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
            {hint}
          </p>
        )}
        {documentsError ? (
          <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
            The uploaded PDF record could not be loaded. {documentsError}
          </p>
        ) : documentsLoading && documents.length === 0 ? (
          <div className="flex h-72 items-center justify-center rounded-lg border border-border/70">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : documents.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border/70 p-6 text-center text-sm text-muted-foreground">
            {emptyMessage}
          </p>
        ) : (
          <>
            {documents.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {documents.map((doc) => (
                  <Button
                    key={doc.id}
                    type="button"
                    size="sm"
                    variant={doc.id === selected?.id ? "secondary" : "ghost"}
                    onClick={() => setSelectedId(doc.id)}
                  >
                    {doc.file_name}
                  </Button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              <span>{selected?.file_name}</span>
              <span>{selected ? `${(selected.size_bytes / 1024).toFixed(1)} KB` : ""}</span>
              <span className="font-mono break-all">SHA-256 {selected?.sha256?.slice(0, 16)}…</span>
            </div>

            {isLoading ? (
              <div className="flex h-72 items-center justify-center rounded-lg border border-border/70">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : error ? (
              <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
                The PDF could not be opened. The secure link may have expired, or you may not have
                access to this branch or document. Use View to request a fresh link.{" "}
                {(error as Error)?.message}
              </p>
            ) : signedUrl ? (
              <>
                <object
                  key={signedUrl}
                  data={signedUrl}
                  type="application/pdf"
                  title={selected?.file_name ?? "Production order PDF"}
                  className="h-[540px] w-full rounded-lg border border-border/70 bg-background"
                >
                  <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
                    <p>This browser could not display the PDF inline.</p>
                    <a
                      className="font-medium text-primary underline underline-offset-4"
                      href={signedUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open the PDF in a new tab
                    </a>
                  </div>
                </object>
                <p className="text-[11px] text-muted-foreground">
                  If the preview stays blank, use Open above to view the PDF in a new tab.
                </p>
              </>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
