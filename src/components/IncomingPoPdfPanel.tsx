import type { RefObject } from "react";
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Loader2,
  Lock,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatFileSize, type IncomingOrderDocument } from "@/lib/incoming-po";

type Props = {
  documents: IncomingOrderDocument[];
  selectedDocument: IncomingOrderDocument | null;
  onSelectDocument: (id: string) => void;
  signedUrl: string | null;
  signedUrlLoading: boolean;
  signedUrlError: string | null;
  documentsLoading: boolean;
  documentsError: string | null;
  onView: () => void;
  onDownload: () => void;
  downloadBusy: boolean;
  onEdit?: () => void;
  isAccounts: boolean;
  rootFallback: boolean;
  emptyMessage: string;
  previewRef: RefObject<HTMLDivElement | null>;
};

function formatUploadedAt(value?: string | null): string {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(
    undefined,
    { day: "2-digit", month: "short", year: "numeric" },
  );
}

function formatUploadedAtFull(value?: string | null): string {
  if (!value) return "Upload date not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function verificationMeta(status?: string | null) {
  if (status === "verified") {
    return {
      label: "Verified",
      icon: ShieldCheck,
      className: "border-success/30 bg-success/10 text-success",
    };
  }
  if (status === "failed") {
    return {
      label: "Verification failed",
      icon: AlertTriangle,
      className: "border-destructive/30 bg-destructive/10 text-destructive",
    };
  }
  return {
    label: "Verification pending",
    icon: ShieldCheck,
    className: "border-warning/30 bg-warning/10 text-warning",
  };
}

export function IncomingPoPdfPanel({
  documents,
  selectedDocument,
  onSelectDocument,
  signedUrl,
  signedUrlLoading,
  signedUrlError,
  documentsLoading,
  documentsError,
  onView,
  onDownload,
  downloadBusy,
  onEdit,
  isAccounts,
  rootFallback,
  emptyMessage,
  previewRef,
}: Props) {
  const verification = verificationMeta(selectedDocument?.verification_status);
  const VerificationIcon = verification.icon;

  return (
    <Card className="glass overflow-hidden border-border/60">
      <CardHeader className="border-b border-border/50 bg-secondary/20 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2.5 text-base">
            <span className="grid h-8 w-8 place-items-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
              <FileText className="h-4 w-4" />
            </span>
            Order PDF
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className="gap-1 border-border/70 bg-background/40 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"
            >
              <Lock className="h-3 w-3" />
              Private
            </Badge>
            {signedUrl && (
              <Button variant="ghost" size="sm" asChild>
                <a href={signedUrl} target="_blank" rel="noreferrer">
                  <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                  Open in new tab
                </a>
              </Button>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4 p-5">
        {rootFallback && (
          <p className="rounded-lg border border-border/60 bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground">
            This revision has no PDF of its own yet. The viewer shows the original PDF from the root
            order; no other document is substituted.
          </p>
        )}

        {documentsError ? (
          <div className="flex items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
            <div className="min-w-0">
              <p className="text-sm font-medium text-destructive">
                The registered PDF record could not be loaded.
              </p>
              <p className="mt-0.5 break-words text-xs text-muted-foreground">{documentsError}</p>
            </div>
          </div>
        ) : documentsLoading && documents.length === 0 ? (
          <div className="space-y-4" aria-busy="true">
            <div className="flex items-center gap-3 rounded-xl border border-border/50 bg-background/30 p-4">
              <Skeleton className="h-12 w-12 shrink-0 rounded-xl" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
              <Skeleton className="hidden h-9 w-28 rounded-md sm:block" />
            </div>
            <Skeleton className="h-[58vh] min-h-[360px] w-full rounded-xl sm:h-[68vh] sm:min-h-[480px]" />
          </div>
        ) : documents.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/70 bg-background/20 px-6 py-16 text-center">
            <span className="grid h-14 w-14 place-items-center rounded-full border border-warning/30 bg-warning/10 text-warning">
              <FileText className="h-7 w-7" />
            </span>
            <p className="text-sm font-medium">{emptyMessage}</p>
            <p className="max-w-md text-xs text-muted-foreground">
              {isAccounts
                ? "Accounts can view and download the original PDF once it has been attached and the order is confirmed."
                : "Attach the original customer PDF from the order screen. Nothing is displayed here until a document is registered."}
            </p>
            {!isAccounts && onEdit && (
              <Button variant="outline" size="sm" onClick={onEdit}>
                Attach PDF
              </Button>
            )}
          </div>
        ) : (
          <>
            {documents.length > 1 && (
              <div className="flex flex-wrap gap-2" role="tablist" aria-label="Registered PDFs">
                {documents.map((doc) => {
                  const active = doc.id === selectedDocument?.id;
                  return (
                    <Button
                      key={doc.id}
                      type="button"
                      size="sm"
                      variant={active ? "secondary" : "ghost"}
                      className={cn("max-w-full", active && "ring-1 ring-primary/40")}
                      role="tab"
                      aria-selected={active}
                      onClick={() => onSelectDocument(doc.id)}
                    >
                      <FileText className="mr-1.5 h-3.5 w-3.5 shrink-0" />
                      <span className="max-w-[220px] truncate">{doc.file_name}</span>
                    </Button>
                  );
                })}
              </div>
            )}

            <div className="flex flex-col gap-4 rounded-xl border border-border/50 bg-background/30 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-destructive/20 bg-destructive/10 text-destructive">
                  <FileText className="h-6 w-6" />
                </span>
                <div className="min-w-0">
                  <p
                    className="truncate text-sm font-medium"
                    title={selectedDocument?.file_name ?? undefined}
                  >
                    {selectedDocument?.file_name ?? "Registered PDF"}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span>PDF document</span>
                    <span aria-hidden="true">·</span>
                    <span title="File size">{formatFileSize(selectedDocument?.size_bytes)}</span>
                    <span aria-hidden="true">·</span>
                    <span title={formatUploadedAtFull(selectedDocument?.uploaded_at)}>
                      Uploaded {formatUploadedAt(selectedDocument?.uploaded_at)}
                    </span>
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <Badge
                      variant="outline"
                      className={cn("gap-1 text-[10px] font-semibold", verification.className)}
                    >
                      <VerificationIcon className="h-3 w-3" />
                      {verification.label}
                    </Badge>
                    {selectedDocument?.sha256 && (
                      <span
                        className="font-mono text-[10px] text-muted-foreground/80"
                        title={selectedDocument.sha256}
                      >
                        SHA-256 {selectedDocument.sha256.slice(0, 12)}…
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button onClick={onView} disabled={!selectedDocument}>
                  <Eye className="mr-1.5 h-4 w-4" />
                  View PDF
                </Button>
                <Button
                  variant="outline"
                  onClick={onDownload}
                  disabled={!selectedDocument || downloadBusy}
                >
                  {downloadBusy ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="mr-1.5 h-4 w-4" />
                  )}
                  Download
                </Button>
              </div>
            </div>

            <div
              ref={previewRef}
              tabIndex={-1}
              className="scroll-mt-24 overflow-hidden rounded-xl border border-border/60 bg-black/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {signedUrlLoading ? (
                <div className="flex h-[58vh] min-h-[360px] max-h-[900px] flex-col items-center justify-center gap-3 sm:h-[68vh] sm:min-h-[480px]">
                  <Loader2 className="h-7 w-7 animate-spin text-primary" />
                  <p className="text-sm text-muted-foreground">Preparing the secure PDF link…</p>
                </div>
              ) : signedUrlError ? (
                <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 p-6 text-center">
                  <AlertTriangle className="h-8 w-8 text-destructive" />
                  <p className="text-sm font-medium text-destructive">
                    The PDF could not be opened.
                  </p>
                  <p className="max-w-md break-words text-xs text-muted-foreground">
                    {signedUrlError}
                  </p>
                  <Button variant="outline" size="sm" onClick={onView}>
                    Try again
                  </Button>
                </div>
              ) : signedUrl ? (
                <object
                  key={signedUrl}
                  data={signedUrl}
                  type="application/pdf"
                  title={selectedDocument?.file_name ?? "Production order PDF"}
                  className="h-[58vh] min-h-[360px] max-h-[900px] w-full bg-white sm:h-[68vh] sm:min-h-[480px]"
                >
                  <div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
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
              ) : (
                <div className="flex min-h-[320px] flex-col items-center justify-center gap-2 p-6 text-center">
                  <FileText className="h-8 w-8 text-muted-foreground/60" />
                  <p className="text-sm text-muted-foreground">No PDF preview is available.</p>
                </div>
              )}
            </div>

            <p className="text-[11px] text-muted-foreground">
              The preview uses a short-lived signed link to the private Storage object. If it stays
              blank, use “Open in new tab” or “Download”.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
