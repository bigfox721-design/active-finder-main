import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { PageTitle } from "@/components/PageTitle";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { useBranch } from "@/hooks/useBranch";
import { toast } from "sonner";
import { MessageSquare, Loader2, Plus, Trash2, Phone, Users } from "lucide-react";

type WhatsAppConfigRow = {
  id: string;
  provider: string;
  phone_number_id: string;
  business_account_id: string | null;
  is_active: boolean;
  created_at: string;
};

type WhatsAppContactRow = {
  id: string;
  user_id: string | null;
  phone_number: string;
  name: string;
  role: string;
  is_active: boolean;
};

const CONTACT_ROLES = [
  { value: "purchase", label: "Purchase Team" },
  { value: "quality", label: "Quality Team" },
  { value: "manager", label: "Manager" },
  { value: "production", label: "Production Team" },
  { value: "all", label: "All Teams" },
];

export default function WhatsAppConfig() {
  const qc = useQueryClient();
  const { branchId } = useBranch();

  // Config form
  const [provider, setProvider] = useState("twilio");
  const [apiKey, setApiKey] = useState("");
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [businessAccountId, setBusinessAccountId] = useState("");

  // Contact form
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactRole, setContactRole] = useState("purchase");

  const { data: configs = [], isLoading: configsLoading } = useQuery({
    queryKey: ["whatsapp_config", branchId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_config")
        .select(
          "id, provider, phone_number_id, business_account_id, is_active, branch_id, created_at",
        )
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as WhatsAppConfigRow[];
    },
  });

  const { data: contacts = [], isLoading: contactsLoading } = useQuery({
    queryKey: ["whatsapp_contacts", branchId],
    enabled: !!branchId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_contacts")
        .select("*")
        .eq("branch_id", branchId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as WhatsAppContactRow[];
    },
  });

  const saveConfigMutation = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("whatsapp_config").insert({
        provider,
        api_key: apiKey,
        phone_number_id: phoneNumberId,
        business_account_id: businessAccountId || null,
        branch_id: branchId,
        is_active: true,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp_config"] });
      toast.success("WhatsApp config saved");
      setApiKey("");
      setPhoneNumberId("");
      setBusinessAccountId("");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const addContactMutation = useMutation({
    mutationFn: async () => {
      if (!contactName || !contactPhone) {
        throw new Error("Name and phone required");
      }
      const { error } = await supabase.from("whatsapp_contacts").insert({
        name: contactName,
        phone_number: contactPhone,
        role: contactRole,
        branch_id: branchId,
        is_active: true,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp_contacts"] });
      toast.success("Contact added");
      setContactName("");
      setContactPhone("");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const deleteContactMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("whatsapp_contacts").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp_contacts"] });
      toast.success("Contact deleted");
    },
  });

  const toggleConfigMutation = useMutation({
    mutationFn: async ({ id, is_active }: { id: string; is_active: boolean }) => {
      const { error } = await supabase.from("whatsapp_config").update({ is_active }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp_config"] });
    },
  });

  return (
    <AppShell>
      <div className="flex items-center gap-3 mb-6">
        <div className="h-10 w-10 grid place-items-center rounded-lg bg-primary/15 text-primary">
          <MessageSquare className="h-5 w-5" />
        </div>
        <div>
          <PageTitle>
            WhatsApp <span className="text-gradient">Config</span>
          </PageTitle>
          <p className="text-sm text-muted-foreground">
            Configure WhatsApp notifications for team alerts
          </p>
        </div>
      </div>

      {/* API Configuration */}
      <Card className="p-5 mb-6">
        <h2 className="text-base font-semibold mb-4 flex items-center gap-2">
          <MessageSquare className="h-4 w-4" /> API Configuration
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
          <div>
            <Label>Provider</Label>
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="twilio">Twilio</SelectItem>
                <SelectItem value="meta">Meta (WhatsApp Business)</SelectItem>
                <SelectItem value="360dialog">360dialog</SelectItem>
                <SelectItem value="wati">WATI</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>API Key</Label>
            <Input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Enter API key"
            />
          </div>
          <div>
            <Label>Phone Number ID</Label>
            <Input
              value={phoneNumberId}
              onChange={(e) => setPhoneNumberId(e.target.value)}
              placeholder="e.g., +14155238886"
            />
          </div>
          <div>
            <Label>Business Account ID (Optional)</Label>
            <Input
              value={businessAccountId}
              onChange={(e) => setBusinessAccountId(e.target.value)}
              placeholder="For Meta provider"
            />
          </div>
        </div>

        <Button
          onClick={() => saveConfigMutation.mutate()}
          disabled={saveConfigMutation.isPending || !apiKey || !phoneNumberId}
        >
          {saveConfigMutation.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin mr-2" />
          ) : (
            <Plus className="h-4 w-4 mr-2" />
          )}
          Save Configuration
        </Button>

        {/* Existing configs */}
        {configs.length > 0 && (
          <div className="mt-4">
            <h3 className="text-sm font-medium mb-2">Saved Configurations</h3>
            <div className="space-y-2">
              {configs.map((config) => (
                <div
                  key={config.id}
                  className="flex items-center justify-between p-3 rounded-lg border border-border/60 bg-secondary/40"
                >
                  <div className="flex items-center gap-3">
                    <Badge variant="outline">{config.provider}</Badge>
                    <span className="text-sm">{config.phone_number_id}</span>
                  </div>
                  <Switch
                    checked={config.is_active}
                    onCheckedChange={(checked) =>
                      toggleConfigMutation.mutate({
                        id: config.id,
                        is_active: checked,
                      })
                    }
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>

      {/* Contacts */}
      <Card className="p-5">
        <h2 className="text-base font-semibold mb-4 flex items-center gap-2">
          <Users className="h-4 w-4" /> Team Contacts
        </h2>

        {/* Add contact form */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
          <div>
            <Label>Name</Label>
            <Input
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="Contact name"
            />
          </div>
          <div>
            <Label>Phone Number</Label>
            <Input
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
              placeholder="+919876543210"
            />
          </div>
          <div>
            <Label>Role</Label>
            <Select value={contactRole} onValueChange={setContactRole}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CONTACT_ROLES.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end">
            <Button
              onClick={() => addContactMutation.mutate()}
              disabled={addContactMutation.isPending || !contactName || !contactPhone}
              className="w-full"
            >
              {addContactMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <Plus className="h-4 w-4 mr-2" />
              )}
              Add Contact
            </Button>
          </div>
        </div>

        {/* Contacts list */}
        {contactsLoading ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Phone</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {contacts.map((contact) => (
                  <TableRow key={contact.id}>
                    <TableCell className="font-medium">{contact.name}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1">
                        <Phone className="h-3 w-3" />
                        {contact.phone_number}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {CONTACT_ROLES.find((r) => r.value === contact.role)?.label ?? contact.role}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge variant={contact.is_active ? "default" : "secondary"}>
                        {contact.is_active ? "Active" : "Inactive"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => deleteContactMutation.mutate(contact.id)}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {contacts.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                      No contacts added yet. Add team members to receive WhatsApp notifications.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>
    </AppShell>
  );
}
