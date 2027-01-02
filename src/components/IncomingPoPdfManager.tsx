import { useRef, useState } from "react";
import { AlertTriangle, FileText, Loader2, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { IncomingPoPdfViewer } from "@/components/IncomingPoPdfViewer";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  useDeleteIncomingPoDocument,
  useUploadIncomingPoDocument,
} from "@/hooks/useIncomingProductionOrders";
import { isPdfFile } from "@/lib/incoming-po";
import { canUploadPdfForStatus, type IncomingPoSafeDocument } from "@/lib/incoming-po-workflow";
import { Link } from "@/lib/router-shim";

type Props = {
  orderId: string;
  orderStatus: string;
  document: IncomingPoSafeDocument | null;
  documentsLoading?: boolean;
  documentsError?: string | null;
  canManage: boolean;
  readOnlyMessage?: string;
  fullViewHref?: string;
  onChanged?: () => void;
};

export function IncomingPoPdfManager({
  orderId,
  orderStatus,
  document,
  documentsLoading = false,
  documentsError = null,
  canManage,
  readOnlyMessage = "Read-only access. You can view and download this PDF.",
  fullViewHref,
  onChanged,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const uploadMutation = useUploadIncomingPoDocument();
  const deleteMutation = useDeleteIncomingPoDocument();

  const canChangePdf = canManage && canUploadPdfForStatus(orderStatus);

  const resetFile = () => {
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleUpload = async (selected = file) => {
    if (!selected) {
      toast.error("Select a PDF first.");
      return;
    }
    if (!isPdfFile(selected)) {
      toast.error("Only PDF files up to 25 MB are accepted.");
      return;
    }

    try {
      const result = await uploadMutation.mutateAsync({
        orderId,
        file: selected,
        expectedDocumentId: document?.id ?? null,
      });
      resetFile();
      if (result?.cleanupWarning) {
        toast.warning(result.cleanupWarning);
      } else {
        toast.success("PDF uploaded and verified.");
      }
      onChanged?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not upload the PDF.");
    }
  };

  const handleDelete = async () => {
    if (!document) return;
    try {
      const result = await deleteMutation.mutateAsync({
        orderId,
        documentId: document.id,
      });
      if (!result.success) {
        toast.error(result.message);
        if (result.partial) onChanged?.();
        return;
      }
      setDeleteOpen(false);
      toast.success(result.message);
      onChanged?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete the PDF.");
    }
  };

  return (
    <>
      {document ? (
        <IncomingPoPdfViewer
          orderId={orderId}
          document={document}
          documentsLoading={documentsLoading}
          documentsError={documentsError}
          actions={
            <>
              {fullViewHref && (
                <Button variant="outline" size="sm" asChild>
                  <Link to={fullViewHref}>Full view</Link>
                </Button>
              )}
              {canChangePdf && (
                <>
                <input
                  ref={fileRef}
                  type="file"
                  hidden
                  accept="application/pdf,.pdf"
                  onChange={(event) => {
                    const selected = event.target.files?.[0];
                    event.target.value = "";
                    if (selected) void handleUpload(selected);
                  }}
                />
                <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}
                  disabled={uploadMutation.isPending || deleteMutation.isPending}>
                  {uploadMutation.isPending ? "Replacing…" : "Replace PDF"}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => setDeleteOpen(true)}
                  disabled={deleteMutation.isPending || uploadMutation.isPending}
                >
                  {deleteMutation.isPending ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Delete PDF
                </Button>
                </>
              )}
            </>
          }
        />
      ) : canChangePdf ? (
        <Card className="glass border-dashed border-border/70">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Upload className="h-4 w-4 text-primary" />
              Upload one PDF
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor={`incoming-po-upload-${orderId}`}>Customer Production Order PDF</Label>
              <Input
                id={`incoming-po-upload-${orderId}`}
                ref={fileRef}
                type="file"
                accept="application/pdf,.pdf"
                disabled={uploadMutation.isPending}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
              <p className="text-xs text-muted-foreground">
                PDF only, maximum 25 MB. The file is verified on the server before it is attached.
              </p>
            </div>
            {file && (
              <p className="text-xs text-muted-foreground">
                {file.name} · {(file.size / 1024).toFixed(1)} KB
              </p>
            )}
            <Button
              onClick={() => void handleUpload()}
              disabled={!file || uploadMutation.isPending}
            >
              {uploadMutation.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Upload className="mr-2 h-4 w-4" />
              )}
              Upload PDF
            </Button>
          </CardContent>
        </Card>
      ) : (
        <IncomingPoPdfViewer
          orderId={orderId}
          document={null}
          documentsLoading={documentsLoading}
          documentsError={documentsError}
          emptyMessage="No PDF is attached to this order."
          emptyHint={readOnlyMessage}
        />
      )}

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this PDF?</DialogTitle>
            <DialogDescription>
              This removes only the PDF attached to this Production Order. The order, its customer
              and all other records are kept. You can upload another PDF afterwards.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-xs text-warning">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>The PDF is removed from this order. Linked document history is retained.</span>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteOpen(false)}
              disabled={deleteMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDelete()}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="mr-2 h-4 w-4" />
              )}
              Delete PDF
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
