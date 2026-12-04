import { useEffect, useMemo, useState } from "react";
import { Download, ExternalLink, FileText, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useBigfoxSignedUrl } from "@/hooks/useBigfoxSalesOrders";
import type { BigfoxSalesOrderDocument } from "@/lib/bigfox-sales-order";

type Props = {
  documents: BigfoxSalesOrderDocument[];
  title?: string;
  emptyMessage?: string;
  documentsLoading?: boolean;
  documentsError?: string | null;
};

export function BigfoxSalesOrderPdfViewer({
  documents,
  title = "BIGFOX Sales Order PDF",
  emptyMessage = "No PDF is attached to this sales order yet.",
  documentsLoading = false,
  documentsError = null,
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
  } = useBigfoxSignedUrl(selected?.storage_path ?? null);

  return (
    <Card className="glass">
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="flex items-center gap-2 text-base">
          <FileText className="h-4 w-4 text-primary" />
          {title}
        </CardTitle>
        <Badge variant="outline" className="gap-1 text-[10px]">
          Private
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        {documentsError ? (
          <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
            The PDF record could not be loaded. {documentsError}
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
              <span>{selected ? `${((selected.size_bytes ?? 0) / 1024).toFixed(1)} KB` : ""}</span>
              <span className="font-mono break-all">SHA-256 {selected?.sha256?.slice(0, 16)}…</span>
            </div>
            {isLoading ? (
              <div className="flex h-72 items-center justify-center rounded-lg border border-border/70">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : error ? (
              <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
                The PDF could not be opened. The secure link may have expired or you may not have
                access. {(error as Error)?.message}
              </p>
            ) : signedUrl ? (
              <>
                <object
                  key={signedUrl}
                  data={signedUrl}
                  type="application/pdf"
                  title={selected?.file_name ?? "Sales order PDF"}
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
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" asChild>
                    <a href={signedUrl} target="_blank" rel="noreferrer">
                      <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                      Open
                    </a>
                  </Button>
                  <Button variant="outline" size="sm" asChild>
                    <a href={signedUrl} download={selected?.file_name ?? "sales-order.pdf"}>
                      <Download className="mr-1.5 h-3.5 w-3.5" />
                      Download
                    </a>
                  </Button>
                </div>
              </>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}