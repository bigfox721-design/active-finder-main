import { useEffect, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useIncomingPoDocumentUrl } from "@/hooks/useIncomingProductionOrders";
import { formatFileSize } from "@/lib/incoming-po";
import {
  describeIncomingPoVerificationStatus,
  type IncomingPoSafeDocument,
} from "@/lib/incoming-po-workflow";

type Props = {
  orderId: string;
  document: IncomingPoSafeDocument | null;
  documentsLoading?: boolean;
  documentsError?: string | null;
  emptyMessage?: string;
  emptyHint?: string;
  actions?: ReactNode;
};

function withDownloadParam(url: string, fileName: string) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}download=${encodeURIComponent(fileName || "production-order.pdf")}`;
}

const formatUploadedAt = (value: string | null | undefined) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
};

export function IncomingPoPdfViewer({
  orderId,
  document,
  documentsLoading = false,
  documentsError = null,
  emptyMessage = "No PDF is attached to this order yet.",
  emptyHint,
  actions,
}: Props) {
  const documentId = document?.id ?? null;
  const urlQuery = useIncomingPoDocumentUrl(orderId, documentId);
  const pdf = urlQuery.data?.pdf;
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  const signedUrl = pdf ? localUrl : urlQuery.data?.signedUrl ?? null;
  useEffect(() => {
    if (!pdf) return;
    const url = URL.createObjectURL(pdf);
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pdf]);
  const urlError = (urlQuery.error as Error | null)?.message ?? null;

  const openInNewTab = () => {
    if (!signedUrl) return;
    window.open(signedUrl, "_blank", "noopener,noreferrer");
  };

  const download = () => {
    if (!signedUrl || !document) return;
    const anchor = window.document.createElement("a");
    anchor.href = signedUrl.startsWith("blob:") ? signedUrl : withDownloadParam(signedUrl, document.file_name);
    if (signedUrl.startsWith("blob:")) anchor.download = document.file_name;
    anchor.rel = "noreferrer";
    anchor.target = "_blank";
    window.document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  if (documentsLoading) {
    return (
      <Card className="glass">
        <CardContent className="flex items-center gap-3 p-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          Checking the registered PDF…
        </CardContent>
      </Card>
    );
  }

  if (documentsError) {
    return (
      <Card className="glass border-destructive/40">
        <CardContent className="flex items-start gap-3 p-5">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
          <div>
            <p className="text-sm font-semibold text-destructive">Could not load the PDF record.</p>
            <p className="mt-1 break-words text-xs text-muted-foreground">{documentsError}</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (!document) {
    return (
      <Card className="glass border-dashed border-border/70">
        <CardContent className="p-8 text-center">
          <FileText className="mx-auto h-10 w-10 text-muted-foreground/50" />
          <p className="mt-3 font-medium">{emptyMessage}</p>
          {emptyHint && <p className="mt-1 text-sm text-muted-foreground">{emptyHint}</p>}
        </CardContent>
      </Card>
    );
  }

  const verification = describeIncomingPoVerificationStatus(document.verification_status);
  const VerificationIcon =
    verification.state === "verified"
      ? ShieldCheck
      : verification.state === "failed"
        ? AlertTriangle
        : Clock;
  const verificationClass =
    verification.state === "verified"
      ? "border-success/30 text-success"
      : verification.state === "failed"
        ? "border-destructive/40 text-destructive"
        : "border-warning/40 text-warning";

  return (
    <Card className="glass">
      <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <CardTitle className="flex min-w-0 items-center gap-2 text-base">
            <FileText className="h-4 w-4 shrink-0 text-primary" />
            <span className="truncate" title={document.file_name}>
              {document.file_name}
            </span>
          </CardTitle>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{formatFileSize(document.size_bytes)}</span>
            <span>·</span>
            <span>Uploaded {formatUploadedAt(document.uploaded_at)}</span>
            <Badge
              variant="outline"
              className={`gap-1 ${verificationClass}`}
              title={verification.description}
            >
              <VerificationIcon className="h-3 w-3" />
              {verification.label}
            </Badge>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
          <Button
            variant="outline"
            size="sm"
            onClick={openInNewTab}
            disabled={!signedUrl || urlQuery.isLoading}
          >
            <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
            Open
          </Button>
          <Button size="sm" onClick={download} disabled={!signedUrl || urlQuery.isLoading}>
            <Download className="mr-1.5 h-3.5 w-3.5" />
            Download
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {urlError ? (
          <div className="flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <div>
              <p className="text-sm font-medium text-destructive">The PDF could not be opened.</p>
              <p className="mt-1 break-words text-xs text-muted-foreground">{urlError}</p>
            </div>
          </div>
        ) : !signedUrl ? (
          <div className="flex min-h-[240px] items-center justify-center rounded-lg border border-border/60 bg-secondary/20">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              Preparing a private viewing link…
            </div>
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-border/60 bg-background">
            <iframe
              title={document.file_name}
              src={signedUrl}
              className="h-[70vh] min-h-[320px] w-full"
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
