import { useEffect, useState, type ComponentProps } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "@/hooks/useBranch";
import { useAuth } from "@/hooks/useAuth";

const photoId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function qcPhotoIds(value: unknown): string[] {
  if (typeof value === "string" && !photoId.test(value)) {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return [value].flat(Infinity).filter((id): id is string => typeof id === "string" && photoId.test(id));
}

export async function uploadQcImage(file: Blob, name: string) {
  const { data, error } = await supabase.storage.from("qc-photos").upload(name, file, {
    contentType: file.type,
  });
  if (error || !data || !photoId.test(data.path)) throw new Error("Failed to upload photo");
  return data.path;
}

export function QcImage({ src, open, ...props }: ComponentProps<"img"> & { open?: boolean }) {
  const { branchId } = useBranch();
  const { user } = useAuth();
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    setUrl(undefined);
    if (!src || !photoId.test(src) || !branchId || !user) return;
    let active = true;
    let objectUrl: string | undefined;
    void supabase.storage.from("qc-photos").download(src).then(({ data }) => {
      if (!active || !data) return;
      objectUrl = URL.createObjectURL(data);
      setUrl(objectUrl);
    }).catch(() => setUrl(undefined));
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src, branchId, user]);
  const image = <img {...props} src={url} />;
  return open && url ? <a href={url} target="_blank" rel="noopener noreferrer">{image}</a> : image;
}
