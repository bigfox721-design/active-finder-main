import { QcImage, qcPhotoIds, uploadQcImage } from "@/components/QcImage";
import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useProducts } from "@/hooks/useProduction";
import { useLocation } from "@/lib/router-shim";
import {
  useQualityChecks,
  useQualityDashboard,
  useRecordQualityCheck,
} from "@/hooks/useQualityChecks";
import { useBranch } from "@/hooks/useBranch";
import { useRole } from "@/hooks/useRole";
import {
  ClipboardCheck,
  Loader2,
  Plus,
  Camera,
  Trash2,
  CheckCircle2,
  XCircle,
  Truck,
  BarChart3,
  Video,
  X,
  RefreshCw,
  Calendar,
  Search,
  Download,
  History,
  ZoomIn,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Factory,
} from "lucide-react";
import { toast } from "sonner";
import { fmtNum, todayISO } from "@/lib/format";
import { supabase } from "@/integrations/supabase/client";
import * as XLSX from "xlsx";
import {
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { ShieldCheck } from "lucide-react";

interface CameraCaptureProps {
  onCapture: (url: string) => void;
  disabled?: boolean;
}

function CameraCapture({ onCapture, disabled }: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [streaming, setStreaming] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setStreaming(false);
    setSwitching(false);
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  useEffect(() => {
    const video = videoRef.current;
    if (streaming && streamRef.current && video) {
      video.srcObject = streamRef.current;
      video.play().catch(() => {});
    }
  }, [streaming]);

  const startCamera = async (mode?: "environment" | "user") => {
    const camMode = mode ?? facingMode;
    setError(null);

    // Stop existing stream completely
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    // Small delay to release camera hardware
    await new Promise((r) => setTimeout(r, 300));

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: camMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      streamRef.current = stream;
      setFacingMode(camMode);
      setStreaming(true);
      setSwitching(false);
    } catch (err: any) {
      console.error("Camera error:", err);
      setError(err?.message || "Camera access denied");
      setSwitching(false);
      setStreaming(false);
      toast.error("Camera access denied. Please allow camera in browser settings.");
    }
  };

  const switchCamera = async () => {
    if (switching) return;
    const newMode = facingMode === "environment" ? "user" : "environment";
    setSwitching(true);
    await startCamera(newMode);
  };

  const capture = async () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) {
      toast.error("Camera not ready");
      return;
    }

    if (!video.videoWidth || !video.videoHeight) {
      toast.error("Video not ready. Tap Capture again.");
      return;
    }

    try {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        toast.error("Failed to get canvas context");
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((b) => resolve(b), "image/jpeg", 0.9);
      });

      if (!blob) {
        toast.error("Failed to capture image");
        return;
      }

      setUploading(true);
      onCapture(await uploadQcImage(blob, "qc-capture-" + Date.now() + ".jpg"));
      toast.success("Photo captured");
      stopCamera();
    } catch (err: any) {
      console.error("Capture error:", err);
      toast.error("Capture failed: " + (err?.message || "Unknown error"));
    }
    setUploading(false);
  };

  return (
    <div className="border rounded-lg p-3">
      <canvas ref={canvasRef} className="hidden" />
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="w-full h-48 object-cover rounded-lg bg-black"
        style={{ display: streaming ? "block" : "none" }}
      />
      {!streaming && !switching ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => startCamera()}
          disabled={disabled || uploading}
          className="w-full h-24 border-dashed"
        >
          <div className="text-center">
            <Video className="h-6 w-6 mx-auto mb-1 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">Open Camera</span>
          </div>
        </Button>
      ) : (
        <div className="space-y-2 mt-2">
          {error && <p className="text-xs text-destructive">{error}</p>}
          {switching && (
            <div className="flex items-center justify-center h-48 bg-black/10 rounded-lg">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              <span className="ml-2 text-sm text-muted-foreground">Switching camera...</span>
            </div>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              onClick={capture}
              disabled={uploading || switching}
              className="flex-1 gap-2"
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" />
              )}
              {uploading ? "Saving..." : "Capture"}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={switchCamera}
              disabled={uploading || switching}
              title="Switch camera"
            >
              <RefreshCw className={`h-4 w-4 ${switching ? "animate-spin" : ""}`} />
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={stopCamera}
              disabled={uploading || switching}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function PhotoViewerContent({
  viewer,
}: {
  viewer: { before: string[]; after: string[]; rejection: string[]; title: string };
}) {
  const allPhotos = [...viewer.before, ...viewer.after, ...viewer.rejection];
  const [zoomIdx, setZoomIdx] = useState<number | null>(null);
  const [compare, setCompare] = useState(false);

  const fixPhotos = qcPhotoIds;
  const bf = fixPhotos(viewer.before);
  const af = fixPhotos(viewer.after);
  const rf = fixPhotos(viewer.rejection);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        {allPhotos.length > 1 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCompare(!compare)}
            className="text-xs gap-1"
          >
            <ZoomIn className="h-3 w-3" /> {compare ? "Exit Compare" : "Compare Before/After"}
          </Button>
        )}
      </div>

      {compare && bf.length > 0 && af.length > 0 ? (
        <div className="grid grid-cols-2 gap-4">
          <div>
            <h3 className="text-sm font-medium mb-2">Before QC</h3>
            <div className="space-y-2">
              {bf.slice(0, 1).map((url, i) => (
                <QcImage
                  key={i}
                  src={url}
                  alt="Before"
                  className="w-full h-48 object-cover rounded-lg border cursor-pointer hover:opacity-80"
                  onClick={() => setZoomIdx(0)}
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = "none";
                  }}
                />
              ))}
            </div>
          </div>
          <div>
            <h3 className="text-sm font-medium mb-2">After QC</h3>
            <div className="space-y-2">
              {af.slice(0, 1).map((url, i) => (
                <QcImage
                  key={i}
                  src={url}
                  alt="After"
                  className="w-full h-48 object-cover rounded-lg border cursor-pointer hover:opacity-80"
                  onClick={() => setZoomIdx(bf.length)}
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = "none";
                  }}
                />
              ))}
            </div>
          </div>
        </div>
      ) : (
        <>
          {bf.length > 0 && (
            <div>
              <h3 className="text-sm font-medium mb-2">Before QC ({bf.length})</h3>
              <div className="flex flex-wrap gap-2">
                {bf.map((url, i) => (
                  <QcImage
                    key={i}
                    src={url}
                    alt={`Before ${i + 1}`}
                    className="h-36 w-36 object-cover rounded-lg border cursor-pointer hover:opacity-80"
                    onClick={() => setZoomIdx(i)}
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = "none";
                    }}
                  />
                ))}
              </div>
            </div>
          )}
          {af.length > 0 && (
            <div>
              <h3 className="text-sm font-medium mb-2">After QC ({af.length})</h3>
              <div className="flex flex-wrap gap-2">
                {af.map((url, i) => (
                  <QcImage
                    key={i}
                    src={url}
                    alt={`After ${i + 1}`}
                    className="h-36 w-36 object-cover rounded-lg border cursor-pointer hover:opacity-80"
                    onClick={() => setZoomIdx(bf.length + i)}
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = "none";
                    }}
                  />
                ))}
              </div>
            </div>
          )}
          {rf.length > 0 && (
            <div>
              <h3 className="text-sm font-medium mb-2 text-destructive">
                Rejection Photos ({rf.length})
              </h3>
              <div className="flex flex-wrap gap-2">
                {rf.map((url, i) => (
                  <QcImage
                    key={i}
                    src={url}
                    alt={`Rejection ${i + 1}`}
                    className="h-36 w-36 object-cover rounded-lg border border-destructive/30 cursor-pointer hover:opacity-80"
                    onClick={() => setZoomIdx(bf.length + af.length + i)}
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = "none";
                    }}
                  />
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {zoomIdx !== null && allPhotos[zoomIdx] && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center"
          onClick={() => setZoomIdx(null)}
        >
          <button className="absolute top-4 right-4 text-white" onClick={() => setZoomIdx(null)}>
            <X className="h-6 w-6" />
          </button>
          <div className="flex items-center gap-4">
            {zoomIdx > 0 && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomIdx(zoomIdx - 1);
                }}
                className="text-white"
              >
                <ChevronLeft className="h-8 w-8" />
              </button>
            )}
            <QcImage
              src={allPhotos[zoomIdx]}
              alt="Zoomed"
              className="max-h-[80vh] max-w-[90vw] object-contain rounded"
              onClick={(e) => e.stopPropagation()}
            />
            {zoomIdx < allPhotos.length - 1 && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setZoomIdx(zoomIdx + 1);
                }}
                className="text-white"
              >
                <ChevronRight className="h-8 w-8" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ProductHistoryDialog({
  productId,
  userMap,
}: {
  productId: string;
  userMap: Record<string, string>;
}) {
  const { branchId } = useBranch();
  const [history, setHistory] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!branchId || !productId) return;
    setLoading(true);
    supabase
      .from("quality_checks")
      .select("*, products!inner(name)")
      .eq("product_id", productId)
      .eq("branch_id", branchId)
      .order("checked_at", { ascending: false })
      .then(({ data }) => {
        setHistory(data ?? []);
        setLoading(false);
      });
  }, [branchId, productId]);

  if (loading) return <Loader2 className="h-6 w-6 animate-spin mx-auto mt-4" />;
  if (history.length === 0)
    return (
      <p className="text-sm text-muted-foreground text-center py-4">
        No quality check history found.
      </p>
    );

  return (
    <div className="space-y-3">
      {history.map((h) => (
        <div key={h.id} className="p-3 rounded-lg bg-secondary/30 border">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium">{h.checked_at}</span>
            <span
              className={`text-xs px-2 py-0.5 rounded-full font-medium ${h.rejected_qty === 0 ? "bg-emerald-500/10 text-emerald-700" : "bg-red-500/10 text-red-700"}`}
            >
              {h.rejected_qty === 0 ? "Pass" : "Fail"}
            </span>
          </div>
          <div className="flex gap-3 text-xs text-muted-foreground">
            <span>Total: {h.total_produced}</span>
            <span className="text-emerald-600">Passed: {h.passed_qty}</span>
            <span className="text-red-500">Rejected: {h.rejected_qty}</span>
          </div>
          {h.rejection_reason && (
            <p className="text-xs text-red-500 mt-1">Reason: {h.rejection_reason}</p>
          )}
          {h.checked_by && (
            <p className="text-xs text-muted-foreground mt-1">By: {userMap[h.checked_by] ?? "—"}</p>
          )}
        </div>
      ))}
    </div>
  );
}

function QAPendingBatches() {
  const { branchId } = useBranch();
  const qc = useQueryClient();
  const [reworkQtys, setReworkQtys] = useState<Record<string, number>>({});
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [showReject, setShowReject] = useState<Record<string, boolean>>({});
  // Reinspection form state
  const [reinspectionReworkQtys, setReinspectionReworkQtys] = useState<Record<string, number>>({});
  const [reinspectionReasons, setReinspectionReasons] = useState<Record<string, string>>({});

  const { data: batches = [], isLoading } = useQuery({
    queryKey: ["finished_goods_pending", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("finished_goods")
        .select(
          "*, product:products(name, unit), sub_product:sub_products(name), production_order:production_orders(quantity)",
        )
        .eq("qa_status", "pending")
        .order("produced_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });

  // Pending reinspection batches (from rework completion)
  const { data: reinspectionBatches = [], isLoading: reinspectionLoading } = useQuery({
    queryKey: ["finished_goods_reinspection", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("finished_goods")
        .select(
          "*, product:products(name, unit), sub_product:sub_products(name), production_order:production_orders(quantity)",
        )
        .eq("qa_status", "pending_reinspection")
        .order("produced_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },
  });

  // Rework orders (pending + in_progress)
  const { data: reworkOrders = [] } = useQuery({
    queryKey: ["rework_orders", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      let q = (supabase as any)
        .from("rework_orders")
        .select(
          "*, product:products(name, unit), sub_product:sub_products(name), production_order:production_orders(quantity)",
        )
        .in("status", ["pending", "in_progress"])
        .order("created_at", { ascending: false });
      if (branchId) q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });

  const approveMutation = useMutation({
    mutationFn: async ({
      fgId,
      passedQty,
      reworkQty,
      reworkReason,
    }: {
      fgId: string;
      passedQty: number;
      reworkQty?: number;
      reworkReason?: string;
    }) => {
      const { data, error } = await (supabase as any).rpc("process_qa_result", {
        p_finished_goods_id: fgId,
        p_passed_qty: passedQty,
        p_rework_qty: reworkQty ?? 0,
        p_rework_reason: reworkReason ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data: any) => {
      const isReinspection = data?.is_reinspection;
      const reworkQty = data?.rework_qty ?? 0;
      if (reworkQty > 0) {
        toast.success(
          isReinspection
            ? `Reinspection: ${data.passed_qty} passed, ${reworkQty} returned for rework.`
            : `Partial approval: ${data.passed_qty} approved, ${reworkQty} sent for rework.`,
        );
      } else {
        toast.success("Batch approved — moved to approved stock for billing.");
      }
      qc.invalidateQueries({ queryKey: ["finished_goods_pending"] });
      qc.invalidateQueries({ queryKey: ["finished_goods_reinspection"] });
      qc.invalidateQueries({ queryKey: ["finished_goods"] });
      qc.invalidateQueries({ queryKey: ["approved_stock_summary"] });
      qc.invalidateQueries({ queryKey: ["stock_history"] });
      qc.invalidateQueries({ queryKey: ["inventory_logs"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
      qc.invalidateQueries({ queryKey: ["rework_orders"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to approve"),
  });

  const rejectMutation = useMutation({
    mutationFn: async ({
      fgId,
      reason,
      reworkQty,
    }: {
      fgId: string;
      reason: string;
      reworkQty: number;
    }) => {
      const { data, error } = await (supabase as any).rpc("reject_finished_goods", {
        p_finished_goods_id: fgId,
        p_reason: reason,
        p_rework_qty: reworkQty,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (_data: any) => {
      qc.invalidateQueries({ queryKey: ["rejected_stock"] });
      const reworkQty = _data?.rework_qty ?? 0;
      toast.success(
        reworkQty > 0
          ? `Batch rejected — rework order created for ${reworkQty} units.`
          : "Batch rejected — will not be available for billing.",
      );
      qc.invalidateQueries({ queryKey: ["finished_goods_pending"] });
      qc.invalidateQueries({ queryKey: ["finished_goods"] });
      qc.invalidateQueries({ queryKey: ["rework_orders"] });
      setReworkQtys({});
      setRejectReasons({});
      setShowReject({});
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to reject"),
  });

  const startReworkMutation = useMutation({
    mutationFn: async (reworkOrderId: string) => {
      const { data, error } = await (supabase as any).rpc("start_rework", {
        p_rework_order_id: reworkOrderId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Rework started — production can begin.");
      qc.invalidateQueries({ queryKey: ["rework_orders"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to start rework"),
  });

  const completeReworkMutation = useMutation({
    mutationFn: async ({
      reworkOrderId,
      actualQty,
    }: {
      reworkOrderId: string;
      actualQty?: number;
    }) => {
      const { data, error } = await (supabase as any).rpc("complete_rework", {
        p_rework_order_id: reworkOrderId,
        p_actual_qty: actualQty ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Rework completed — reworked quantity sent to QA for re-inspection.");
      qc.invalidateQueries({ queryKey: ["rework_orders"] });
      qc.invalidateQueries({ queryKey: ["finished_goods_pending"] });
      qc.invalidateQueries({ queryKey: ["finished_goods_reinspection"] });
      qc.invalidateQueries({ queryKey: ["finished_goods"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to complete rework"),
  });

  if (isLoading) return null;

  return (
    <>
      {/* QA Pending Batches */}
      {batches.length > 0 && (
        <>
          <div className="flex items-center gap-2 mb-4">
            <Factory className="h-4.5 w-4.5 text-orange-500" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              QA Pending — Production Batches
            </h2>
            <span className="text-xs bg-orange-500/10 text-orange-600 px-2 py-0.5 rounded-full font-medium">
              {batches.length}
            </span>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            Review batches and approve for billing, or reject with optional rework quantity.
            Reworked items return to QA for re-inspection.
          </p>
          <div className="overflow-x-auto mb-6">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left py-2 px-3">Batch</th>
                  <th className="text-left py-2 px-3">Product</th>
                  <th className="text-right py-2 px-3">Produced</th>
                  <th className="text-right py-2 px-3">Order Qty</th>
                  <th className="text-left py-2 px-3">Produced At</th>
                  <th className="text-right py-2 px-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b: any) => {
                  const isRejecting = showReject[b.id];
                  const reworkQty = reworkQtys[b.id] ?? 0;
                  return (
                    <tr key={b.id} className="border-b last:border-0 hover:bg-orange-500/5">
                      <td className="py-2.5 px-3 text-xs font-mono text-muted-foreground">
                        {b.batch_number ?? "—"}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="font-medium">{b.product?.name ?? "Unknown"}</span>
                        {b.sub_product && (
                          <span className="text-xs text-muted-foreground ml-1">
                            ({b.sub_product.name})
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-semibold">
                        {b.quantity}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-muted-foreground">
                        {b.production_order?.quantity ?? "—"}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-muted-foreground">
                        {new Date(b.produced_at).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {!isRejecting ? (
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              size="sm"
                              className="h-7 text-xs gap-1 bg-green-600 hover:bg-green-700"
                              disabled={approveMutation.isPending}
                              onClick={() =>
                                approveMutation.mutate({ fgId: b.id, passedQty: b.quantity })
                              }
                            >
                              {approveMutation.isPending ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3 w-3" />
                              )}
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs gap-1 text-red-600 border-red-200 hover:bg-red-50"
                              onClick={() => setShowReject((prev) => ({ ...prev, [b.id]: true }))}
                            >
                              <XCircle className="h-3 w-3" />
                              Reject
                            </Button>
                          </div>
                        ) : (
                          <div className="flex flex-col items-end gap-2 min-w-[220px]">
                            <Input
                              type="number"
                              min={0}
                              max={b.quantity}
                              value={reworkQtys[b.id] ?? ""}
                              onChange={(e) =>
                                setReworkQtys((prev) => ({
                                  ...prev,
                                  [b.id]: Number(e.target.value),
                                }))
                              }
                              placeholder="Rework qty (0 = no rework)"
                              className="h-7 text-xs w-full"
                            />
                            <Input
                              value={rejectReasons[b.id] ?? ""}
                              onChange={(e) =>
                                setRejectReasons((prev) => ({ ...prev, [b.id]: e.target.value }))
                              }
                              placeholder="Rejection reason"
                              className="h-7 text-xs w-full"
                            />
                            <div className="flex gap-1">
                              <Button
                                size="sm"
                                className="h-6 text-[10px] gap-1"
                                disabled={rejectMutation.isPending}
                                onClick={() =>
                                  rejectMutation.mutate({
                                    fgId: b.id,
                                    reason: rejectReasons[b.id] || "Failed QA inspection",
                                    reworkQty: reworkQtys[b.id] ?? 0,
                                  })
                                }
                              >
                                {rejectMutation.isPending ? (
                                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                ) : (
                                  <XCircle className="h-2.5 w-2.5" />
                                )}
                                Confirm Reject
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                className="h-6 text-[10px]"
                                onClick={() => {
                                  setShowReject((prev) => ({ ...prev, [b.id]: false }));
                                  setReworkQtys((prev) => ({ ...prev, [b.id]: 0 }));
                                }}
                              >
                                Cancel
                              </Button>
                            </div>
                            {reworkQty > 0 && (
                              <p className="text-[10px] text-amber-600">
                                Rework: {reworkQty} units → Production
                              </p>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Pending Reinspection — Reworked Batches */}
      {reinspectionBatches.length > 0 && (
        <>
          <div className="flex items-center gap-2 mb-4 mt-6">
            <RefreshCw className="h-4.5 w-4.5 text-blue-500" />
            <h2 className="text-base font-semibold text-blue-700">
              QA Reinspection — Reworked Batches
            </h2>
            <span className="text-xs bg-blue-500/10 text-blue-600 px-2 py-0.5 rounded-full font-medium">
              {reinspectionBatches.length}
            </span>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            Reworked batches awaiting re-inspection. QA inspects ONLY the reworked quantity. Can
            approve, rework-again, or fail.
          </p>
          <div className="overflow-x-auto mb-6">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left py-2 px-3">Batch</th>
                  <th className="text-left py-2 px-3">Product</th>
                  <th className="text-right py-2 px-3">Rework Qty</th>
                  <th className="text-left py-2 px-3">Original Reason</th>
                  <th className="text-left py-2 px-3">Produced At</th>
                  <th className="text-right py-2 px-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {reinspectionBatches.map((b: any) => {
                  const reworkQty = reinspectionReworkQtys[b.id] ?? 0;
                  const reason = reinspectionReasons[b.id] ?? "";
                  const passedQty = b.quantity - reworkQty;
                  return (
                    <tr key={b.id} className="border-b last:border-0 hover:bg-blue-500/5">
                      <td className="py-2.5 px-3 text-xs font-mono text-muted-foreground">
                        {b.batch_number ?? "—"}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="font-medium">{b.product?.name ?? "Unknown"}</span>
                        {b.sub_product && (
                          <span className="text-xs text-muted-foreground ml-1">
                            ({b.sub_product.name})
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-blue-600">
                        {b.quantity}
                      </td>
                      <td className="py-2.5 px-3 text-xs max-w-[200px] truncate text-muted-foreground">
                        {b.notes?.match(/Reason: (.+)/)?.[1] ?? "—"}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-muted-foreground">
                        {new Date(b.produced_at).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2 justify-end">
                          {/* Pass All */}
                          <Button
                            size="sm"
                            className="gap-1 h-7 text-xs"
                            onClick={() =>
                              approveMutation.mutate({
                                fgId: b.id,
                                passedQty: b.quantity,
                              })
                            }
                            disabled={approveMutation.isPending}
                          >
                            <CheckCircle2 className="h-3 w-3" /> Pass All
                          </Button>
                          {/* Partial Pass + Rework Again */}
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1 h-7 text-xs"
                            onClick={() => {
                              if (reworkQty > 0 && reworkQty < b.quantity) {
                                approveMutation.mutate({
                                  fgId: b.id,
                                  passedQty: b.quantity - reworkQty,
                                  reworkQty,
                                  reworkReason: reason || "Rework again",
                                });
                              }
                            }}
                            disabled={
                              approveMutation.isPending || reworkQty <= 0 || reworkQty >= b.quantity
                            }
                          >
                            <RefreshCw className="h-3 w-3" /> Rework Again
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {/* Reinspection Rework-Inline Form */}
          {reinspectionBatches.map((b: any) => {
            const reworkQty = reinspectionReworkQtys[b.id] ?? 0;
            if (reworkQty <= 0) return null;
            return (
              <div
                key={`reinspect-form-${b.id}`}
                className="p-3 mb-4 rounded-lg bg-blue-500/5 border border-blue-500/10"
              >
                <div className="text-xs font-medium text-blue-700 mb-2">
                  Reinspection Rework — {b.product?.name} ({b.batch_number})
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <Label className="text-xs">Rework Again Qty</Label>
                    <Input
                      type="number"
                      min={1}
                      max={b.quantity - 1}
                      value={reworkQty}
                      onChange={(e) =>
                        setReinspectionReworkQtys((prev) => ({
                          ...prev,
                          [b.id]: Number(e.target.value),
                        }))
                      }
                      className="h-7 text-xs mt-1"
                    />
                    <p className="text-[10px] text-muted-foreground mt-0.5">
                      Pass: {b.quantity - reworkQty} | Rework: {reworkQty}
                    </p>
                  </div>
                  <div className="col-span-2">
                    <Label className="text-xs">Rework Reason</Label>
                    <Input
                      value={reinspectionReasons[b.id] ?? ""}
                      onChange={(e) =>
                        setReinspectionReasons((prev) => ({
                          ...prev,
                          [b.id]: e.target.value,
                        }))
                      }
                      placeholder="Why does this need rework again?"
                      className="h-7 text-xs mt-1"
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </>
      )}

      {/* Rework Orders Queue */}
      {reworkOrders.length > 0 && (
        <>
          <div className="flex items-center gap-2 mb-4">
            <RefreshCw className="h-4.5 w-4.5 text-amber-500" />
            <h2 className="text-base font-semibold text-amber-700">
              Rework Orders — Pending Production
            </h2>
            <span className="text-xs bg-amber-500/10 text-amber-600 px-2 py-0.5 rounded-full font-medium">
              {reworkOrders.length}
            </span>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            These batches were rejected with rework instructions. Start rework, complete production,
            and re-send to QA.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="text-left py-2 px-3">Product</th>
                  <th className="text-left py-2 px-3">Original Batch</th>
                  <th className="text-center py-2 px-3">Cycle</th>
                  <th className="text-right py-2 px-3">Original Qty</th>
                  <th className="text-right py-2 px-3">Rework Qty</th>
                  <th className="text-left py-2 px-3">Reason</th>
                  <th className="text-center py-2 px-3">Status</th>
                  <th className="text-right py-2 px-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {reworkOrders.map((ro: any) => (
                  <tr key={ro.id} className="border-b last:border-0 hover:bg-amber-500/5">
                    <td className="py-2.5 px-3">
                      <span className="font-medium">{ro.product?.name ?? "Unknown"}</span>
                      {ro.sub_product && (
                        <span className="text-xs text-muted-foreground ml-1">
                          ({ro.sub_product.name})
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-xs font-mono text-muted-foreground">
                      {ro.original_batch_number ?? "—"}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span className="text-xs px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 font-medium">
                        C{ro.rework_cycle ?? 1}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-muted-foreground">
                      {ro.original_qty}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-semibold text-amber-600">
                      {ro.rework_qty}
                    </td>
                    <td className="py-2.5 px-3 text-xs text-muted-foreground max-w-[150px] truncate">
                      {ro.rework_reason ?? "—"}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      {ro.status === "pending" ? (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-secondary text-muted-foreground">
                          Pending
                        </span>
                      ) : (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-600">
                          In Progress
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {ro.status === "pending" && (
                        <Button
                          size="sm"
                          className="h-7 text-xs gap-1"
                          disabled={startReworkMutation.isPending}
                          onClick={() => startReworkMutation.mutate(ro.id)}
                        >
                          {startReworkMutation.isPending ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          Start Rework
                        </Button>
                      )}
                      {ro.status === "in_progress" && (
                        <Button
                          size="sm"
                          className="h-7 text-xs gap-1 bg-green-600 hover:bg-green-700"
                          disabled={completeReworkMutation.isPending}
                          onClick={() =>
                            completeReworkMutation.mutate({
                              reworkOrderId: ro.id,
                              actualQty: ro.rework_qty,
                            })
                          }
                        >
                          {completeReworkMutation.isPending ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          Complete & Send to QA
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {batches.length === 0 && reworkOrders.length === 0 && null}
    </>
  );
}

export default function QualityChecksPage() {
  const { branchId, branches } = useBranch();
  const { role } = useRole();
  const userRole = role?.role;
  const { data: products = [] } = useProducts();
  const { data: checks = [] } = useQualityChecks();
  const { data: dashboard, isLoading: dashLoading } = useQualityDashboard(todayISO());
  const recordCheck = useRecordQualityCheck();

  const totalProduced = dashboard?.totalProduced ?? 0;
  const totalPassed = dashboard?.passed ?? 0;
  const totalRejected = dashboard?.rejected ?? 0;
  const totalQC = totalPassed + totalRejected;
  const passRate = totalQC > 0 ? Math.round((totalPassed / totalQC) * 100) : 0;
  const pendingQC = Math.max(0, totalProduced - totalQC);

  const donutData = useMemo(
    () =>
      [
        { name: "Passed", value: totalPassed },
        { name: "Rejected", value: totalRejected },
        { name: "Pending QC", value: pendingQC },
      ].filter((d) => d.value > 0),
    [totalPassed, totalRejected, pendingQC],
  );

  const todayChecks = useMemo(
    () => checks.filter((c) => String((c as any).checked_at ?? "").slice(0, 10) === todayISO()),
    [checks],
  );

  const productStats = useMemo(() => {
    const map = new Map<
      string,
      { name: string; passed: number; rejected: number; total: number }
    >();
    todayChecks.forEach((c) => {
      const name = (c as any).displayName ?? "Unknown";
      const existing = map.get(name) ?? { name, passed: 0, rejected: 0, total: 0 };
      existing.passed += c.passed_qty ?? 0;
      existing.rejected += c.rejected_qty ?? 0;
      existing.total += (c.passed_qty ?? 0) + (c.rejected_qty ?? 0);
      map.set(name, existing);
    });
    return Array.from(map.values()).filter((p) => p.total > 0);
  }, [checks]);

  const [showForm, setShowForm] = useState(false);
  const [formProduct, setFormProduct] = useState("");
  const [formSubProduct, setFormSubProduct] = useState("");
  const [formTotal, setFormTotal] = useState("");
  const [formPassed, setFormPassed] = useState("");
  const [formRejected, setFormRejected] = useState("");
  const [formDelivered, setFormDelivered] = useState("");
  const [formReason, setFormReason] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formDate, setFormDate] = useState(todayISO());
  const [listDate, setListDate] = useState(todayISO());
  const location = useLocation();
  const [photoViewer, setPhotoViewer] = useState<{
    before: string[];
    after: string[];
    rejection: string[];
    title: string;
  } | null>(null);
  const qc = useQueryClient();

  // Feature 10: Batch QC
  const [batchMode, setBatchMode] = useState(false);
  const [batchItems, setBatchItems] = useState<
    Record<
      string,
      { total: number; passed: number; rejected: number; delivered: number; notes: string }
    >
  >({});

  // Feature 2: Search in Quality Checked List
  const [listSearch, setListSearch] = useState("");

  // Feature 3: Date Range Filter
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [useDateRange, setUseDateRange] = useState(false);

  // Feature 4: Product History Dialog
  const [productHistory, setProductHistory] = useState<string | null>(null);

  // Feature 7: Delete QC Entry
  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("quality_checks").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Quality check deleted");
      qc.invalidateQueries({ queryKey: ["quality_checks"] });
      qc.invalidateQueries({ queryKey: ["quality_dashboard"] });
      qc.invalidateQueries({ queryKey: ["entries"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to delete"),
  });

  // Feature 5: Who Performed QC — fetch user names
  const { data: userMap = {} } = useQuery({
    queryKey: ["user_names", branchId, checks.map(c => c.checked_by)],
    enabled: !!branchId,
    queryFn: async () => {
      const ids = [...new Set(checks.map(c => c.checked_by).filter((id): id is string => !!id))];
      if (!ids.length) return {};
      const { data } = await (supabase as any).rpc("get_user_display_names", { p_ids: ids });
      const map: Record<string, string> = {};
      for (const u of data ?? []) {
        map[u.id] = u.name || u.role || "Unknown";
      }
      return map;
    },
  });

  // Track products that have pending resubmission notifications
  const { data: resubmittedProductIds = [] } = useQuery({
    queryKey: ["resubmitted_products", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("notifications")
        .select("reference_id")
        .eq("branch_id", branchId!)
        .eq("type", "quality_resubmission");
      if (error) return [];
      const checkIds = (data ?? []).map((n: { reference_id: string | null }) => n.reference_id).filter((id: string | null): id is string => !!id);
      if (checkIds.length === 0) return [];
      const { data: checks } = await supabase
        .from("quality_checks")
        .select("product_id")
        .in("id", checkIds);
      return (checks ?? []).map((c) => c.product_id);
    },
  });

  const { data: subProducts = [] } = useQuery({
    queryKey: ["sub_products", "quality-checks"],
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sub_products")
        .select("id, product_id, name")
        .order("name");
      if (error) throw error;
      return data as { id: string; product_id: string; name: string }[];
    },
  });

  // Auto-fill from URL params (notification click)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const productName = params.get("product_name");
    const entryDate = params.get("entry_date");
    const completedQty = params.get("completed_qty");

    if (productName || entryDate) {
      setShowForm(true);
      if (entryDate) setFormDate(entryDate);
      if (completedQty) setFormTotal(completedQty);
      if (productName && products.length > 0) {
        const searchName = productName.toLowerCase();
        // 1. Exact match on product
        let match = products.find((p) => p.name.toLowerCase() === searchName);
        // 2. Partial match on product
        if (!match) match = products.find((p) => searchName.includes(p.name.toLowerCase()));
        // 3. Reverse partial (product name is inside search term)
        if (!match) match = products.find((p) => p.name.toLowerCase().includes(searchName));
        if (match) {
          setFormProduct(match.id);
        } else if (subProducts.length > 0) {
          // 4. Search sub_products
          const subMatch = subProducts.find((s) => s.name.toLowerCase() === searchName);
          if (subMatch) {
            setFormProduct(subMatch.product_id);
            setFormSubProduct(subMatch.id);
          }
        }
      }
    }
  }, [location.search, products, subProducts]);

  const filteredChecks = useMemo(() => {
    let result = checks;
    if (useDateRange && dateFrom && dateTo) {
      result = result.filter((c) => {
        const d = (c.checked_at ?? c.created_at ?? "").slice(0, 10);
        return d >= dateFrom && d <= dateTo;
      });
    } else {
      result = result.filter((c) => {
        const raw = String(c.checked_at ?? c.created_at ?? "");
        const checkDate = raw.includes("T") ? raw.slice(0, 10) : raw.slice(0, 10);
        return checkDate === listDate || checkDate.startsWith(listDate);
      });
    }
    if (listSearch) {
      const q = listSearch.toLowerCase();
      result = result.filter((c) => ((c as any).displayName ?? "").toLowerCase().includes(q));
    }
    return result;
  }, [checks, listDate, dateFrom, dateTo, useDateRange, listSearch]);

  const rejectedProducts = useMemo(() => {
    const sorted = [...checks].sort(
      (a, b) =>
        new Date(a.checked_at ?? a.created_at).getTime() -
        new Date(b.checked_at ?? b.created_at).getTime(),
    );
    const latestByProduct = new Map<string, any>();
    for (const c of sorted) {
      latestByProduct.set(c.product_id, c);
    }
    return sorted
      .filter((c) => {
        if ((c.rejected_qty ?? 0) === 0) return false;
        const latest = latestByProduct.get(c.product_id);
        if (latest?.id !== c.id) return false;
        if (resubmittedProductIds.includes(c.product_id)) return false;
        return true;
      })
      .reverse();
  }, [checks, resubmittedProductIds]);

  // Pending resubmission requests (for quality team)
  const { data: pendingResubmissions = [], refetch: refetchResubmissions } = useQuery({
    queryKey: ["pending_resubmissions", branchId],
    enabled: !!branchId && userRole === "quality",
    queryFn: async () => {
      const { data: notifications, error } = await (supabase as any)
        .from("notifications")
        .select("id, title, message, reference_id, created_at, is_read")
        .eq("branch_id", branchId!)
        .eq("type", "quality_resubmission")
        .order("created_at", { ascending: false });
      if (error) return [];

      const results: any[] = [];
      for (const n of notifications ?? []) {
        // Get the rejected quality check details
        if (!n.reference_id || !branchId) continue;
        const { data: qc } = await supabase
          .from("quality_checks")
          .select("product_id, rejected_qty, rejection_reason, checked_at, created_at, production_entry_id")
          .eq("id", n.reference_id)
          .maybeSingle();

        if (!qc?.production_entry_id) continue;

        // Check if a newer QC check exists for this product (resubmission already processed)
        const { data: newerCheck } = await supabase
          .from("quality_checks")
          .select("id, created_at")
          .eq("production_entry_id", qc.production_entry_id)
          .eq("branch_id", branchId)
          .gt("created_at", qc.created_at ?? "")
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (newerCheck) continue; // Already processed

        // Get product name
        const { data: prod } = await supabase
          .from("products")
          .select("name")
          .eq("id", qc.product_id)
          .maybeSingle();

        // Get sub-product name
        const { data: sub } = await supabase
          .from("sub_products")
          .select("name, product_id")
          .eq("id", qc.product_id)
          .maybeSingle();

        let productName = prod?.name ?? qc.product_id;
        if (sub) {
          const { data: parentProd } = await supabase
            .from("products")
            .select("name")
            .eq("id", sub.product_id)
            .maybeSingle();
          productName = `${sub.name} (${parentProd?.name ?? ""})`;
        }

        // Extract who resubmitted from message
        const resubmittedBy =
          n.message?.match(/Resubmitted by:\s*(.+?)[\n\r]/i)?.[1]?.trim() ?? "Unknown";

        results.push({
          notificationId: n.id,
          productName,
          productId: qc.product_id,
          checkedAt: qc.checked_at,
          rejectionReason: qc.rejection_reason,
          previousRejectedQty: qc.rejected_qty,
          resubmittedBy,
          createdAt: n.created_at,
        });
      }
      return results;
    },
  });

  // Rejected stock from batch-based QA system (for manager review)
  const { data: rejectedStock = [], refetch: refetchRejectedStock } = useQuery({
    queryKey: ["rejected_stock", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("rejected_stock_view")
        .select("*")
        .eq("branch_id", branchId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  const reviewRejectedMutation = useMutation({
    mutationFn: async ({
      id,
      decision,
      notes,
    }: {
      id: string;
      decision: string;
      notes?: string;
    }) => {
      const { data, error } = await (supabase as any).rpc("review_rejected_stock", {
        p_rejected_stock_id: id,
        p_decision: decision,
        p_notes: notes ?? null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success("Rejected stock reviewed successfully");
      refetchRejectedStock();
      qc.invalidateQueries({ queryKey: ["rejected_stock"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to review"),
  });

  const handleResubmit = async (check: any) => {
    const productName = (check as any).displayName ?? "Product";

    const resubmitMsg = `Product has been resubmitted for quality checking:\n\nProduct: ${productName}\nResubmitted by: ${userRole === "manager" ? "Manager" : "User"}\nPrevious Rejection Reason: ${check.rejection_reason || "Not specified"}\n\nPlease perform quality check.`;

    const { error } = await (supabase as any).from("notifications").insert({
      branch_id: branchId,
      type: "quality_resubmission",
      title: `Resubmitted: ${productName}`,
      message: resubmitMsg,
      reference_id: check.id,
      is_read: false,
      target_role: "quality",
    });

    if (error) {
      toast.error("Failed to send resubmission notification");
    } else {
      toast.success(`Resubmission notification sent to Quality team for ${productName}`);
    }
  };

  // Feature 1: Export Quality Report
  const exportQualityReport = () => {
    const rows: any[] = [];
    for (const c of filteredChecks) {
      rows.push({
        Date: c.checked_at,
        Product: (c as any).displayName ?? "",
        Total: c.total_produced,
        Passed: c.passed_qty,
        Rejected: c.rejected_qty,
        Delivered: c.delivered_qty,
        Status: c.rejected_qty === 0 ? "Pass" : "Fail",
        "Rejection Reason": c.rejection_reason ?? "",
        Notes: c.quality_notes ?? "",
        "Checked By": c.checked_by ? userMap[c.checked_by] ?? "—" : "—",
      });
    }
    if (rows.length === 0) return toast.error("No data to export");
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Quality Checks");
    XLSX.writeFile(wb, `quality-checks-${todayISO()}.xlsx`);
    toast.success("Exported to Excel");
  };

  // Feature 6: Quality Trend Chart
  const { data: trendData = [] } = useQuery({
    queryKey: ["quality_trend", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data } = await supabase
        .from("quality_checks")
        .select("checked_at, passed_qty, rejected_qty")
        .eq("branch_id", branchId!)
        .order("checked_at", { ascending: true });
      const dayMap: Record<string, { passed: number; rejected: number }> = {};
      for (const c of data ?? []) {
        const d = (c.checked_at ?? "").slice(0, 10);
        if (!dayMap[d]) dayMap[d] = { passed: 0, rejected: 0 };
        dayMap[d].passed += c.passed_qty ?? 0;
        dayMap[d].rejected += c.rejected_qty ?? 0;
      }
      return Object.entries(dayMap)
        .slice(-30)
        .map(([date, v]) => ({
          date,
          passRate:
            v.passed + v.rejected > 0 ? Math.round((v.passed / (v.passed + v.rejected)) * 100) : 0,
          passed: v.passed,
          rejected: v.rejected,
        }));
    },
  });

  const filteredSubProducts = formProduct
    ? subProducts.filter((sp) => sp.product_id === formProduct)
    : [];

  const [photosBefore, setPhotosBefore] = useState<string[]>([]);
  const [photosAfter, setPhotosAfter] = useState<string[]>([]);
  const [photosRejection, setPhotosRejection] = useState<string[]>([]);
  const fileBeforeRef = useRef<HTMLInputElement>(null);
  const fileAfterRef = useRef<HTMLInputElement>(null);
  const fileRejectionRef = useRef<HTMLInputElement>(null);

  const { data: todayProdEntry } = useQuery({
    queryKey: ["entries", "quality-check", branchId, formProduct, formSubProduct, formDate],
    enabled: !!formProduct && !!formDate && !!branchId,
    queryFn: async () => {
      const ids = [formSubProduct || formProduct];

      const { data } = await (supabase as any)
        .from("production_entries")
        .select("id, target_qty, completed_qty, product_id")
        .eq("branch_id", branchId!)
        .in("product_id", ids)
        .eq("entry_date", formDate);
      if (!data || data.length === 0) return null;
      return data.reduce((best: any, row: any) => {
        if (!best || (row.completed_qty ?? 0) > (best.completed_qty ?? 0)) return row;
        return best;
      }, null) as {
        id: string;
        target_qty: number;
        completed_qty: number;
        product_id: string;
      } | null;
    },
  });

  const productionCompleted = !formProduct || (todayProdEntry && todayProdEntry.completed_qty > 0);
  const branchName = branches.find((b) => b.id === branchId)?.name ?? "";

  // Auto-fill from pending production entry
  useEffect(() => {
    if (todayProdEntry && todayProdEntry.completed_qty > 0) {
      const qty = String(todayProdEntry.completed_qty);
      if (!formTotal) setFormTotal(qty);
    }
  }, [todayProdEntry]);

  const resetForm = () => {
    setFormProduct("");
    setFormSubProduct("");
    setFormTotal("");
    setFormPassed("");
    setFormRejected("");
    setFormDelivered("");
    setFormReason("");
    setFormNotes("");
    setFormDate(todayISO());
    setPhotosBefore([]);
    setPhotosAfter([]);
    setPhotosRejection([]);
    setBatchMode(false);
    setBatchItems({});
  };

  const uploadFile = async (file: File): Promise<string | null> => {
    try {
      return await uploadQcImage(file, file.name);
    } catch {
      toast.error("Failed to upload photo");
      return null;
    }
  };

  const handleFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    type: "before" | "after" | "rejection",
  ) => {
    const files = Array.from(e.target.files || []);
    for (const file of files) {
      if (!file.type.startsWith("image/")) {
        toast.error("Please select image files only");
        continue;
      }
      if (file.size > 5 * 1024 * 1024) {
        toast.error("Image must be less than 5MB");
        continue;
      }
      const url = await uploadFile(file);
      if (url) {
        if (type === "before") setPhotosBefore((p) => [...p, url]);
        else if (type === "after") setPhotosAfter((p) => [...p, url]);
        else setPhotosRejection((p) => [...p, url]);
      }
    }
    e.target.value = "";
  };

  const removePhoto = (index: number, type: "before" | "after" | "rejection") => {
    if (type === "before") setPhotosBefore((p) => p.filter((_, i) => i !== index));
    else if (type === "after") setPhotosAfter((p) => p.filter((_, i) => i !== index));
    else setPhotosRejection((p) => p.filter((_, i) => i !== index));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Batch mode submit
    if (batchMode && filteredSubProducts.length > 1) {
      const items = filteredSubProducts
        .map((sp) => ({ sp, data: batchItems[sp.id] }))
        .filter((i) => i.data);
      if (items.length === 0) return toast.error("Enter quantities for at least one sub-product");
      if (photosBefore.length === 0) return toast.error("At least one Before QC photo is required");
      if (photosAfter.length === 0) return toast.error("At least one After QC photo is required");

      let successCount = 0;
      for (const { sp, data } of items) {
        try {
          if (data.rejected > 0) {
            if (!data.notes?.trim()) {
              toast.error(`Rejection reason required for ${sp.name}`);
              continue;
            }
            if (photosRejection.length === 0) {
              toast.error(`Rejection photo required for ${sp.name}`);
              continue;
            }
          }
          // Resolve the production entry for this sub-product; do not reuse an entry across batch submissions.
          const { data: spEntryData } = await (supabase as any)
            .from("production_entries")
            .select("id, target_qty, completed_qty, product_id")
            .in("product_id", [sp.id, sp.product_id])
            .eq("entry_date", formDate)
            .eq("branch_id", branchId!)
            .order("completed_qty", { ascending: false });
          const spEntry = spEntryData?.find((entry: { product_id: string }) => entry.product_id === sp.id);

          if (!spEntry) {
            toast.error(`No production entry found for ${sp.name}. QC not recorded.`);
            continue;
          }

          await recordCheck.mutateAsync({
            product_id: spEntry.product_id,
            production_entry_id: spEntry.id,
            total_produced: data.total,
            passed_qty: data.passed,
            rejected_qty: data.rejected,
            delivered_qty: data.delivered,
            rejection_reason: data.rejected > 0 ? data.notes.trim() : undefined,
            quality_notes: data.notes.trim() || undefined,
            checked_at: formDate,
            photo_before: photosBefore,
            photo_after: photosAfter,
            photo_rejection: photosRejection.length > 0 ? photosRejection : undefined,
          });
          successCount++;
        } catch (err: any) {
          toast.error(`Failed for ${sp.name}: ${err?.message}`);
        }
      }
      if (successCount > 0) {
        toast.success(`Batch QC recorded for ${successCount} sub-product(s)`);
        setShowForm(false);
        resetForm();
      }
      return;
    }

    // Single mode submit
    if (!formProduct) return toast.error("Select a product");
    if (photosBefore.length === 0) return toast.error("At least one Before QC photo is required");
    if (photosAfter.length === 0) return toast.error("At least one After QC photo is required");
    const total = Number(formTotal);
    const passed = Number(formPassed);
    const rejected = Number(formRejected);
    const delivered = Number(formDelivered);
    if (!Number.isFinite(total) || total < 0) return toast.error("Enter a valid total produced");
    if (!Number.isFinite(passed) || passed < 0) return toast.error("Enter a valid passed quantity");
    if (!Number.isFinite(rejected) || rejected < 0)
      return toast.error("Enter a valid rejected quantity");
    if (!Number.isFinite(delivered) || delivered < 0)
      return toast.error("Enter a valid delivered quantity");

    if (rejected > 0) {
      if (!formReason.trim())
        return toast.error("Rejection reason is required when items are rejected");
      if (photosRejection.length === 0)
        return toast.error("At least one rejection photo is required when items are rejected");
    }

    if (![total, passed, rejected, delivered].every(Number.isSafeInteger) || total <= 0 || passed + rejected !== total || delivered > passed)
      return toast.error("Enter whole quantities. Passed and rejected must equal the total, and delivered cannot exceed passed.");
    const effectiveProductId = todayProdEntry?.product_id ?? formProduct;

    // Safeguard: never submit a QC check when no production entry is expected/resolved.
    if (!todayProdEntry) {
      return toast.error(
        "No production entry found for the selected product and date. QC not recorded.",
      );
    }

    try {
      await recordCheck.mutateAsync({
        product_id: effectiveProductId,
        production_entry_id: todayProdEntry.id,
        total_produced: total,
        passed_qty: passed,
        rejected_qty: rejected,
        delivered_qty: delivered,
        rejection_reason: formReason.trim() || undefined,
        quality_notes: formNotes.trim() || undefined,
        checked_at: formDate,
        photo_before: photosBefore,
        photo_after: photosAfter,
        photo_rejection: photosRejection.length > 0 ? photosRejection : undefined,
      });
      toast.success("Quality check recorded");
      setShowForm(false);
      resetForm();
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to record quality check");
    }
  };

  return (
    <AppShell>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Quality Control
            </p>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-success">
              <span className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" />
              Live
            </span>
          </div>
          <h1 className="font-display text-3xl md:text-4xl font-bold tracking-tight mt-1.5 text-gradient">
            Quality <span className="text-gradient">Checks</span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Track passed, rejected, and delivered quantities
            {branchName ? ` for ${branchName}` : ""}
          </p>
        </div>
        {userRole === "quality" && (
          <Dialog open={showForm} onOpenChange={setShowForm}>
            <DialogTrigger asChild>
              <Button className="gap-2">
                <Plus className="h-4 w-4" />
                Record Check
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <div className="flex items-center justify-between">
                  <DialogTitle>Record Quality Check</DialogTitle>
                  {filteredSubProducts.length > 1 && (
                    <Button
                      type="button"
                      variant={batchMode ? "default" : "outline"}
                      size="sm"
                      className="text-xs gap-1"
                      onClick={() => setBatchMode(!batchMode)}
                    >
                      <ClipboardCheck className="h-3 w-3" />{" "}
                      {batchMode ? "Single Mode" : "Batch Mode"}
                    </Button>
                  )}
                </div>
              </DialogHeader>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <Label>Date</Label>
                  <Input
                    type="date"
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                  />
                </div>

                <div>
                  <Label>Product</Label>
                  <Select
                    value={formProduct}
                    onValueChange={(v) => {
                      setFormProduct(v);
                      setFormSubProduct("");
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select product" />
                    </SelectTrigger>
                    <SelectContent>
                      {products.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {filteredSubProducts.length > 0 && (
                  <div>
                    <Label>Sub-Product</Label>
                    <Select value={formSubProduct} onValueChange={setFormSubProduct}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select sub-product (optional)" />
                      </SelectTrigger>
                      <SelectContent>
                        {filteredSubProducts.map((sp) => (
                          <SelectItem key={sp.id} value={sp.id}>
                            {sp.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {/* Feature 10: Batch Mode — show all sub-products with individual quantities */}
                {batchMode && filteredSubProducts.length > 1 && (
                  <div className="space-y-3 p-3 bg-secondary/50 rounded-lg border">
                    <Label className="text-sm font-semibold">
                      Batch QC — Enter quantities for each sub-product
                    </Label>
                    {filteredSubProducts.map((sp) => (
                      <div key={sp.id} className="p-3 bg-background rounded border space-y-2">
                        <p className="text-sm font-medium">{sp.name}</p>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div>
                            <Label className="text-xs">Total</Label>
                            <Input
                              type="number"
                              min="0"
                              value={batchItems[sp.id]?.total ?? ""}
                              onChange={(e) =>
                                setBatchItems((prev) => ({
                                  ...prev,
                                  [sp.id]: {
                                    ...prev[sp.id],
                                    total: Number(e.target.value),
                                    passed: prev[sp.id]?.passed ?? 0,
                                    rejected: prev[sp.id]?.rejected ?? 0,
                                    delivered: prev[sp.id]?.delivered ?? 0,
                                    notes: prev[sp.id]?.notes ?? "",
                                  },
                                }))
                              }
                              className="h-8 text-xs"
                            />
                          </div>
                          <div>
                            <Label className="text-xs">Passed</Label>
                            <Input
                              type="number"
                              min="0"
                              value={batchItems[sp.id]?.passed ?? ""}
                              onChange={(e) =>
                                setBatchItems((prev) => ({
                                  ...prev,
                                  [sp.id]: {
                                    ...prev[sp.id],
                                    passed: Number(e.target.value),
                                    total: prev[sp.id]?.total ?? 0,
                                    rejected: prev[sp.id]?.rejected ?? 0,
                                    delivered: prev[sp.id]?.delivered ?? 0,
                                    notes: prev[sp.id]?.notes ?? "",
                                  },
                                }))
                              }
                              className="h-8 text-xs"
                            />
                          </div>
                          <div>
                            <Label className="text-xs">Rejected</Label>
                            <Input
                              type="number"
                              min="0"
                              value={batchItems[sp.id]?.rejected ?? ""}
                              onChange={(e) =>
                                setBatchItems((prev) => ({
                                  ...prev,
                                  [sp.id]: {
                                    ...prev[sp.id],
                                    rejected: Number(e.target.value),
                                    total: prev[sp.id]?.total ?? 0,
                                    passed: prev[sp.id]?.passed ?? 0,
                                    delivered: prev[sp.id]?.delivered ?? 0,
                                    notes: prev[sp.id]?.notes ?? "",
                                  },
                                }))
                              }
                              className="h-8 text-xs"
                            />
                          </div>
                          <div>
                            <Label className="text-xs">Delivered</Label>
                            <Input
                              type="number"
                              min="0"
                              value={batchItems[sp.id]?.delivered ?? ""}
                              onChange={(e) =>
                                setBatchItems((prev) => ({
                                  ...prev,
                                  [sp.id]: {
                                    ...prev[sp.id],
                                    delivered: Number(e.target.value),
                                    total: prev[sp.id]?.total ?? 0,
                                    passed: prev[sp.id]?.passed ?? 0,
                                    rejected: prev[sp.id]?.rejected ?? 0,
                                    notes: prev[sp.id]?.notes ?? "",
                                  },
                                }))
                              }
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Before QC */}
                <div>
                  <Label className="flex items-center gap-2 mb-2">
                    <Camera className="h-4 w-4" />
                    Photos Before QC <span className="text-destructive">*</span>
                    <span className="text-xs text-muted-foreground">({photosBefore.length})</span>
                  </Label>
                  <input
                    ref={fileBeforeRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => handleFileUpload(e, "before")}
                  />
                  <div className="flex flex-wrap gap-2 mb-2">
                    {photosBefore.map((url, i) => (
                      <div key={i} className="relative">
                        <QcImage
                          src={url}
                          alt={`Before ${i + 1}`}
                          className="w-20 h-20 object-cover rounded-lg border"
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="destructive"
                          className="absolute -top-1.5 -right-1.5 h-5 w-5"
                          onClick={() => removePhoto(i, "before")}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => fileBeforeRef.current?.click()}
                      className="gap-1"
                    >
                      <Plus className="h-3 w-3" /> Upload
                    </Button>
                  </div>
                  <div className="mt-2">
                    <CameraCapture onCapture={(url) => setPhotosBefore((p) => [...p, url])} />
                  </div>
                </div>

                {/* After QC */}
                <div>
                  <Label className="flex items-center gap-2 mb-2">
                    <Camera className="h-4 w-4" />
                    Photos After QC <span className="text-destructive">*</span>
                    <span className="text-xs text-muted-foreground">({photosAfter.length})</span>
                  </Label>
                  <input
                    ref={fileAfterRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={(e) => handleFileUpload(e, "after")}
                  />
                  <div className="flex flex-wrap gap-2 mb-2">
                    {photosAfter.map((url, i) => (
                      <div key={i} className="relative">
                        <QcImage
                          src={url}
                          alt={`After ${i + 1}`}
                          className="w-20 h-20 object-cover rounded-lg border"
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="destructive"
                          className="absolute -top-1.5 -right-1.5 h-5 w-5"
                          onClick={() => removePhoto(i, "after")}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => fileAfterRef.current?.click()}
                      className="gap-1"
                    >
                      <Plus className="h-3 w-3" /> Upload
                    </Button>
                  </div>
                  <div className="mt-2">
                    <CameraCapture onCapture={(url) => setPhotosAfter((p) => [...p, url])} />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Total Produced</Label>
                    <Input
                      type="number"
                      min={0}
                      value={formTotal}
                      onChange={(e) => setFormTotal(e.target.value)}
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <Label>Passed</Label>
                    <Input
                      type="number"
                      min={0}
                      value={formPassed}
                      onChange={(e) => setFormPassed(e.target.value)}
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <Label>Rejected</Label>
                    <Input
                      type="number"
                      min={0}
                      value={formRejected}
                      onChange={(e) => setFormRejected(e.target.value)}
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <Label>Delivered</Label>
                    <Input
                      type="number"
                      min={0}
                      value={formDelivered}
                      onChange={(e) => setFormDelivered(e.target.value)}
                      placeholder="0"
                    />
                  </div>
                </div>
                <div>
                  <Label>
                    Rejection Reason{" "}
                    {Number(formRejected) > 0 && <span className="text-destructive">*</span>}
                  </Label>
                  <textarea
                    value={formReason}
                    onChange={(e) => setFormReason(e.target.value)}
                    placeholder={
                      Number(formRejected) > 0
                        ? "Enter rejection reason (required)"
                        : "Enter reason if any rejected"
                    }
                    rows={2}
                    className="w-full mt-1.5 px-3 py-2 text-sm border rounded-lg bg-background resize-none focus:outline-none focus:ring-2 focus:ring-ring"
                  />
                  {Number(formRejected) > 0 && !formReason.trim() && (
                    <p className="text-xs text-destructive mt-1">Rejection reason is required</p>
                  )}
                </div>

                {Number(formRejected) > 0 && (
                  <div>
                    <Label className="flex items-center gap-2 mb-2">
                      <Camera className="h-4 w-4 text-destructive" />
                      Rejection Photos <span className="text-destructive">*</span>
                      <span className="text-xs text-muted-foreground">
                        ({photosRejection.length})
                      </span>
                    </Label>
                    <input
                      ref={fileRejectionRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => handleFileUpload(e, "rejection")}
                    />
                    <div className="flex flex-wrap gap-2 mb-2">
                      {photosRejection.map((url, i) => (
                        <div key={i} className="relative">
                          <QcImage
                            src={url}
                            alt={`Rejection ${i + 1}`}
                            className="w-20 h-20 object-cover rounded-lg border border-destructive/30"
                          />
                          <Button
                            type="button"
                            size="icon"
                            variant="destructive"
                            className="absolute -top-1.5 -right-1.5 h-5 w-5"
                            onClick={() => removePhoto(i, "rejection")}
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => fileRejectionRef.current?.click()}
                        className="gap-1"
                      >
                        <Plus className="h-3 w-3" /> Upload
                      </Button>
                    </div>
                    <div className="mt-2">
                      <CameraCapture onCapture={(url) => setPhotosRejection((p) => [...p, url])} />
                    </div>
                    {photosRejection.length === 0 && (
                      <p className="text-xs text-destructive mt-1">
                        At least one rejection photo is required
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <Label>Quality Notes</Label>
                  <Textarea
                    value={formNotes}
                    onChange={(e) => setFormNotes(e.target.value)}
                    placeholder="Additional notes about the quality check"
                    rows={2}
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  {!productionCompleted && formProduct && (
                    <p className="text-xs text-warning mr-auto">Complete production first</p>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setShowForm(false);
                      resetForm();
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={recordCheck.isPending || (!productionCompleted && !!formProduct)}
                  >
                    {recordCheck.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    ) : null}
                    Save Check
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        )}
      </header>

      {/* Dashboard Cards */}
      <div className="mb-6 grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
        <Card className="h-full rounded-xl border border-border/60 bg-card/60 p-4 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
              Total Produced
            </p>
            <BarChart3 className="h-4 w-4 text-muted-foreground" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums leading-none">
            {dashLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : fmtNum(totalProduced)}
          </p>
        </Card>
        <Card className="h-full rounded-xl border border-border/60 bg-card/60 p-4 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
              Passed
            </p>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums leading-none text-emerald-600">
            {dashLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : fmtNum(totalPassed)}
          </p>
        </Card>
        <Card className="h-full rounded-xl border border-border/60 bg-card/60 p-4 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
              Rejected
            </p>
            <XCircle className="h-4 w-4 text-red-500" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums leading-none text-red-500">
            {dashLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : fmtNum(totalRejected)}
          </p>
        </Card>
        <Card className="h-full rounded-xl border border-border/60 bg-card/60 p-4 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-semibold uppercase tracking-[0.15em] text-muted-foreground">
              Delivered
            </p>
            <Truck className="h-4 w-4 text-blue-500" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums leading-none text-blue-500">
            {dashLoading ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              fmtNum(dashboard?.delivered ?? 0)
            )}
          </p>
        </Card>
      </div>

      {/* Donut + Product Progress */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
        {/* Pass Rate Donut */}
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 relative overflow-hidden">
          <div className="absolute inset-0 bg-gradient-to-br from-emerald-500/5 via-transparent to-primary/5 pointer-events-none" />
          <div className="relative">
            <div className="flex items-center gap-2 mb-4">
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
              <h3 className="text-sm font-semibold">Overall Pass Rate</h3>
            </div>
            <div className="flex items-center justify-center gap-6">
              <div className="relative w-44 h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={donutData}
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={72}
                      paddingAngle={3}
                      dataKey="value"
                      startAngle={90}
                      endAngle={-270}
                      stroke="none"
                    >
                      {donutData.map((entry) => (
                        <Cell
                          key={entry.name}
                          fill={
                            entry.name === "Passed"
                              ? "#10b981"
                              : entry.name === "Rejected"
                                ? "#ef4444"
                                : "#e5e7eb"
                          }
                        />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <span className="text-3xl font-bold tabular-nums">{passRate}%</span>
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wider">
                    Pass Rate
                  </span>
                </div>
              </div>
              <div className="space-y-3 text-sm">
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full bg-emerald-500" />
                  <span className="text-muted-foreground">Passed</span>
                  <span className="font-semibold ml-auto">{fmtNum(totalPassed)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full bg-red-500" />
                  <span className="text-muted-foreground">Rejected</span>
                  <span className="font-semibold ml-auto">{fmtNum(totalRejected)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full bg-gray-300" />
                  <span className="text-muted-foreground">Pending</span>
                  <span className="font-semibold ml-auto">{fmtNum(pendingQC)}</span>
                </div>
              </div>
            </div>
          </div>
        </Card>

        {/* Per-Product Progress */}
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 relative overflow-hidden">
          <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-transparent to-blue-500/5 pointer-events-none" />
          <div className="relative">
            <h3 className="text-sm font-semibold mb-4">Quality by Product</h3>
            {productStats.length === 0 ? (
              <p className="text-center text-muted-foreground py-8 text-sm">No QC data yet</p>
            ) : (
              <div className="space-y-4">
                {productStats.map((p) => {
                  const passPct = p.total > 0 ? Math.round((p.passed / p.total) * 100) : 0;
                  return (
                    <div key={p.name}>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-sm font-medium truncate mr-2">{p.name}</span>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {passPct}%
                        </span>
                      </div>
                      <div className="h-2.5 bg-muted rounded-full overflow-hidden">
                        <div className="h-full flex gap-px">
                          <div
                            className="bg-emerald-500 rounded-l-full transition-all duration-500"
                            style={{ width: `${p.total > 0 ? (p.passed / p.total) * 100 : 0}%` }}
                          />
                          <div
                            className="bg-red-400 rounded-r-full transition-all duration-500"
                            style={{ width: `${p.total > 0 ? (p.rejected / p.total) * 100 : 0}%` }}
                          />
                        </div>
                      </div>
                      <div className="flex gap-3 mt-1 text-[10px] text-muted-foreground">
                        <span>P: {p.passed}</span>
                        <span>R: {p.rejected}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* QA Pending Batches from Production Orders — quality and manager roles */}
      {(userRole === "quality" || userRole === "manager") && (
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mt-6">
          <QAPendingBatches />
        </Card>
      )}

      {/* Pending Resubmission Requests — Quality Team Only */}
      {userRole === "quality" && pendingResubmissions.length > 0 && (
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mt-6">
          <div className="flex items-center gap-2 mb-4">
            <RefreshCw className="h-4.5 w-4.5 text-blue-500" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Pending Resubmission Requests
            </h2>
            <span className="text-xs bg-blue-500/10 text-blue-600 px-2 py-0.5 rounded-full font-medium">
              {pendingResubmissions.length}
            </span>
          </div>
          <div className="space-y-3">
            {pendingResubmissions.map((r) => (
              <div
                key={r.notificationId}
                className="p-4 rounded-lg bg-blue-500/5 border border-blue-500/10"
              >
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <span className="font-semibold text-sm">{r.productName}</span>
                    <span className="text-xs text-muted-foreground ml-2">
                      Resubmitted by {r.resubmittedBy}
                    </span>
                  </div>
                  <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-blue-500/10 text-blue-700">
                    Pending QC
                  </span>
                </div>
                {r.rejectionReason && (
                  <p className="text-xs text-red-600 mb-2">
                    <span className="font-medium">Previous Rejection:</span> {r.rejectionReason}
                  </p>
                )}
                <p className="text-xs text-muted-foreground mb-2">
                  Originally rejected: {r.previousRejectedQty} units —{" "}
                  {new Date(r.createdAt).toLocaleDateString()}
                </p>
                <Button
                  type="button"
                  size="sm"
                  className="gap-1"
                  onClick={() => {
                    // Check if productId is a sub-product
                    const sub = subProducts.find((s) => s.id === r.productId);
                    if (sub) {
                      setFormProduct(sub.product_id);
                      setFormSubProduct(sub.id);
                    } else {
                      setFormProduct(r.productId);
                      setFormSubProduct("");
                    }
                    setShowForm(true);
                    setFormTotal("");
                    setFormPassed("");
                    setFormRejected("");
                    setFormDelivered("");
                    setFormReason("");
                    setFormNotes(
                      `Resubmission from ${r.resubmittedBy} — Previous rejection: ${r.rejectionReason || "Not specified"}`,
                    );
                    setFormDate(r.checkedAt ?? todayISO());
                    setPhotosBefore([]);
                    setPhotosAfter([]);
                    setPhotosRejection([]);
                  }}
                >
                  <ClipboardCheck className="h-3 w-3" /> Perform Quality Check
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Rejected Products — Resubmit for QC */}
      {rejectedProducts.length > 0 && (
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mt-6">
          <div className="flex items-center gap-2 mb-4">
            <XCircle className="h-4.5 w-4.5 text-red-500" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Rejected Products — Needs Rectification
            </h2>
            <span className="text-xs bg-red-500/10 text-red-600 px-2 py-0.5 rounded-full font-medium">
              {rejectedProducts.length}
            </span>
          </div>
          <div className="space-y-3">
            {rejectedProducts.map((c) => (
              <div key={c.id} className="p-4 rounded-lg bg-red-500/5 border border-red-500/10">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <span className="font-semibold text-sm">
                      {(c as any).displayName ?? "Product"}
                    </span>
                    <span className="text-xs text-muted-foreground ml-2">
                      {new Date(c.checked_at ?? c.created_at).toLocaleDateString()}{" "}
                      {new Date(c.created_at).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-red-500/10 text-red-700">
                    Rejected: {c.rejected_qty}
                  </span>
                </div>
                {c.rejection_reason && (
                  <p className="text-xs text-red-600 mb-2">
                    <span className="font-medium">Reason:</span> {c.rejection_reason}
                  </p>
                )}
                <div className="flex items-center gap-3">
                  {((c.photo_rejection?.length ?? 0) > 0 ||
                    (c.photo_before?.length ?? 0) > 0 ||
                    (c.photo_after?.length ?? 0) > 0) && (
                    <button
                      type="button"
                      onClick={() =>
                        setPhotoViewer({
                          before: c.photo_before ?? [],
                          after: c.photo_after ?? [],
                          rejection: c.photo_rejection ?? [],
                          title: `Rejection: ${(c as any).displayName ?? "Product"} — ${new Date(c.checked_at ?? c.created_at).toLocaleDateString()}`,
                        })
                      }
                      className="text-xs text-primary underline hover:no-underline"
                    >
                      View Photos (
                      {(c.photo_before?.length ?? 0) +
                        (c.photo_after?.length ?? 0) +
                        (c.photo_rejection?.length ?? 0)}
                      )
                    </button>
                  )}
                  {(userRole === "manager" || userRole === "user") && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="gap-1 ml-auto"
                      onClick={() => handleResubmit(c)}
                    >
                      <RefreshCw className="h-3 w-3" /> Resubmit for QC
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Rejected Stock — Manager Review (Batch-Based QA) */}
      {rejectedStock.length > 0 && (
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mt-6">
          <div className="flex items-center gap-2 mb-4">
            <XCircle className="h-4.5 w-4.5 text-red-500" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Rejected Stock — Manager Review
            </h2>
            <span className="text-xs bg-red-500/10 text-red-600 px-2 py-0.5 rounded-full font-medium">
              {rejectedStock.filter((r: any) => r.status === "pending").length} pending
            </span>
          </div>
          <p className="text-xs text-muted-foreground mb-3">
            Batches rejected during QA inspection. Manager can review and decide disposition.
          </p>
          <div className="space-y-3">
            {rejectedStock.map((rs: any) => (
              <div
                key={rs.id}
                className={`p-4 rounded-lg border ${
                  rs.status === "pending"
                    ? "bg-red-500/5 border-red-500/10"
                    : "bg-green-500/5 border-green-500/10"
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <span className="font-semibold text-sm">{rs.product_name}</span>
                    {rs.sub_product_name && (
                      <span className="text-xs text-muted-foreground ml-1">
                        ({rs.sub_product_name})
                      </span>
                    )}
                    {rs.batch_number && (
                      <span className="text-xs font-mono text-muted-foreground ml-2">
                        {rs.batch_number}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-red-500/10 text-red-700">
                      Rejected: {rs.quantity}
                    </span>
                    {rs.rework_qty > 0 && (
                      <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-amber-500/10 text-amber-700">
                        Rework: {rs.rework_qty}
                      </span>
                    )}
                    {rs.status === "reviewed" && (
                      <span className="text-xs px-2.5 py-1 rounded-full font-medium bg-green-500/10 text-green-700">
                        {rs.manager_decision === "approved_for_rework"
                          ? "Approved for Rework"
                          : rs.manager_decision === "disposed"
                            ? "Disposed"
                            : "Returned to Stock"}
                      </span>
                    )}
                  </div>
                </div>
                {rs.rejection_reason && (
                  <p className="text-xs text-red-600 mb-2">
                    <span className="font-medium">Reason:</span> {rs.rejection_reason}
                  </p>
                )}
                {rs.status === "reviewed" && rs.manager_notes && (
                  <p className="text-xs text-green-600 mb-2">
                    <span className="font-medium">Manager Notes:</span> {rs.manager_notes}
                  </p>
                )}
                {rs.status === "pending" && userRole === "manager" && (
                  <div className="flex items-center gap-2 mt-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1 text-green-600 border-green-200 hover:bg-green-50"
                      onClick={() =>
                        reviewRejectedMutation.mutate({
                          id: rs.id,
                          decision: "approved_for_rework",
                          notes: "Approved for rework",
                        })
                      }
                      disabled={reviewRejectedMutation.isPending}
                    >
                      <RefreshCw className="h-3 w-3" /> Approve Rework
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1 text-red-600 border-red-200 hover:bg-red-50"
                      onClick={() =>
                        reviewRejectedMutation.mutate({
                          id: rs.id,
                          decision: "disposed",
                          notes: "Disposed after review",
                        })
                      }
                      disabled={reviewRejectedMutation.isPending}
                    >
                      <XCircle className="h-3 w-3" /> Dispose
                    </Button>
                  </div>
                )}
                <div className="text-xs text-muted-foreground mt-2">
                  Rejected: {new Date(rs.created_at).toLocaleString("en-IN")}
                  {rs.reviewed_at && (
                    <> | Reviewed: {new Date(rs.reviewed_at).toLocaleString("en-IN")}</>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mt-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="h-4.5 w-4.5 text-primary" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Quality Checked List
            </h2>
            <span className="text-xs text-muted-foreground">({filteredChecks.length})</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Search product..."
                value={listSearch}
                onChange={(e) => setListSearch(e.target.value)}
                className="pl-8 h-8 w-[160px] text-xs"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              className="gap-1 h-8 text-xs"
              onClick={() => setUseDateRange(!useDateRange)}
            >
              <Calendar className="h-3 w-3" /> {useDateRange ? "Single Date" : "Date Range"}
            </Button>
            {useDateRange ? (
              <div className="flex items-center gap-1">
                <Input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="w-[130px] h-8 text-xs"
                />
                <span className="text-xs text-muted-foreground">to</span>
                <Input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="w-[130px] h-8 text-xs"
                />
              </div>
            ) : (
              <Input
                type="date"
                value={listDate}
                onChange={(e) => setListDate(e.target.value)}
                className="w-[140px] h-8 text-xs"
              />
            )}
            <Button
              variant="outline"
              size="sm"
              className="gap-1 h-8 text-xs"
              onClick={exportQualityReport}
            >
              <Download className="h-3 w-3" /> Export
            </Button>
          </div>
        </div>
        {filteredChecks.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">
            No quality checks for {new Date(listDate + "T00:00:00").toLocaleDateString()}
          </p>
        ) : (
          <div className="space-y-3">
            {filteredChecks.map((c) => (
              <div key={c.id} className="p-4 rounded-lg bg-secondary/30 border">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setProductHistory(c.product_id)}
                      className="font-semibold text-sm text-primary hover:underline"
                    >
                      {(c as any).displayName ?? c.products?.name ?? "—"}
                    </button>
                    <span className="text-xs text-muted-foreground">
                      {new Date(c.checked_at + "T00:00:00").toLocaleDateString()}{" "}
                      {new Date(c.created_at).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                    {c.checked_by && (
                      <span className="text-xs text-muted-foreground flex items-center gap-1">
                        <ClipboardCheck className="h-3 w-3" /> {userMap[c.checked_by] ?? "—"}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs px-2.5 py-1 rounded-full font-medium ${
                        c.rejected_qty === 0
                          ? "bg-emerald-500/10 text-emerald-700"
                          : "bg-red-500/10 text-red-700"
                      }`}
                    >
                      {c.rejected_qty === 0 ? "Pass" : "Fail"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (confirm("Delete this quality check?")) deleteMutation.mutate(c.id);
                      }}
                      className="text-red-400 hover:text-red-600 p-1"
                      title="Delete"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex gap-4 text-sm mb-3">
                  <span>Total: {c.total_produced}</span>
                  <span className="text-emerald-600">Passed: {c.passed_qty}</span>
                  <span className="text-red-500">Rejected: {c.rejected_qty}</span>
                  <span className="text-blue-500">Delivered: {c.delivered_qty}</span>
                </div>
                {c.quality_notes && (
                  <p className="text-xs text-muted-foreground mb-2">{c.quality_notes}</p>
                )}
                {((c.photo_before && c.photo_before.length > 0) ||
                  (c.photo_after && c.photo_after.length > 0)) && (
                  <button
                    type="button"
                    onClick={() =>
                      setPhotoViewer({
                        before: c.photo_before ?? [],
                        after: c.photo_after ?? [],
                        rejection: c.photo_rejection ?? [],
                        title: `${(c as any).displayName ?? "Product"} — ${new Date(c.checked_at).toLocaleDateString()}`,
                      })
                    }
                    className="text-xs text-primary underline hover:no-underline"
                  >
                    View Photos (
                    {(c.photo_before?.length ?? 0) +
                      (c.photo_after?.length ?? 0) +
                      (c.photo_rejection?.length ?? 0)}
                    )
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Feature 6: Quality Trend Chart */}
      {trendData.length > 1 && (
        <Card className="rounded-xl border border-border/60 bg-card/60 p-5 mt-6">
          <div className="flex items-center gap-2 mb-4">
            <BarChart3 className="h-4 w-4 text-muted-foreground" />
            <h2 className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
              Quality Trend (Last 30 Days)
            </h2>
          </div>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={trendData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e0e0e0" />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={(v) => v.slice(5)} />
              <YAxis domain={[0, 100]} tick={{ fontSize: 10 }} />
              <Tooltip formatter={(v: number) => `${v}%`} labelFormatter={(l) => `Date: ${l}`} />
              <Line
                type="monotone"
                dataKey="passRate"
                stroke="#10b981"
                strokeWidth={2}
                dot={{ r: 2 }}
                name="Pass Rate %"
              />
            </LineChart>
          </ResponsiveContainer>
        </Card>
      )}

      {/* Feature 4: Product History Dialog */}
      <Dialog open={!!productHistory} onOpenChange={() => setProductHistory(null)}>
        <DialogContent className="sm:max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <History className="h-4 w-4" /> Quality Check History
            </DialogTitle>
          </DialogHeader>
          {productHistory && <ProductHistoryDialog productId={productHistory} userMap={userMap} />}
        </DialogContent>
      </Dialog>

      {/* Photo Viewer Dialog */}
      <Dialog open={!!photoViewer} onOpenChange={() => setPhotoViewer(null)}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{photoViewer?.title ?? "Photos"}</DialogTitle>
          </DialogHeader>
          {photoViewer && <PhotoViewerContent viewer={photoViewer} />}
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
