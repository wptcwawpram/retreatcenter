"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Combobox } from "@/components/ui/combobox";
import { AlertCircle, Loader2 } from "lucide-react";

// Lists this long get a searchable combobox instead of a plain select
const SEARCHABLE_THRESHOLD = 10;

export interface FormField {
  name: string;
  label: string;
  type?: "text" | "email" | "tel" | "number" | "date" | "select" | "textarea" | "checkbox";
  placeholder?: string;
  required?: boolean;
  options?: { label: string; value: string }[];
  defaultValue?: string | number | boolean;
  colSpan?: 1 | 2;
  min?: number;
  step?: number;
}

interface FormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  fields: FormField[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  initialValues?: any;
  onSubmit: (values: Record<string, unknown>) => Promise<void>;
  submitLabel?: string;
  isEdit?: boolean;
}

export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  fields,
  initialValues,
  onSubmit,
  submitLabel,
  isEdit = false,
}: FormDialogProps) {
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const defaults: Record<string, unknown> = {};
    fields.forEach((f) => {
      defaults[f.name] = initialValues?.[f.name] ?? f.defaultValue ?? (f.type === "checkbox" ? false : "");
    });
    return defaults;
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Parent opened the dialog (e.g. "Add Guest" button): start from a clean form,
  // not whatever was typed last time
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      const defaults: Record<string, unknown> = {};
      fields.forEach((f) => {
        defaults[f.name] = initialValues?.[f.name] ?? f.defaultValue ?? (f.type === "checkbox" ? false : "");
      });
      setValues(defaults);
      setError("");
    }
  }

  // Reset when dialog opens with new initialValues
  const handleOpenChange = (o: boolean) => {
    if (o) {
      const defaults: Record<string, unknown> = {};
      fields.forEach((f) => {
        defaults[f.name] = initialValues?.[f.name] ?? f.defaultValue ?? (f.type === "checkbox" ? false : "");
      });
      setValues(defaults);
      setError("");
    }
    onOpenChange(o);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await onSubmit(values);
      onOpenChange(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message
        : err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message)
        : "Something went wrong";
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const updateValue = (name: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [name]: value }));
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {fields.map((field) => (
              <div key={field.name} className={field.colSpan === 2 ? "sm:col-span-2" : ""}>
                {field.type === "checkbox" ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id={field.name}
                      checked={!!values[field.name]}
                      onChange={(e) => updateValue(field.name, e.target.checked)}
                      className="h-4 w-4 rounded border-border text-sidebar-primary focus:ring-sidebar-primary"
                    />
                    <Label htmlFor={field.name} className="cursor-pointer">{field.label}</Label>
                  </div>
                ) : (
                  <>
                    <Label htmlFor={field.name} className="mb-1.5 block text-sm">
                      {field.label}
                      {field.required && <span className="text-red-500 ml-0.5">*</span>}
                    </Label>
                    {field.type === "select" ? (
                      (field.options?.length ?? 0) >= SEARCHABLE_THRESHOLD ? (
                        <Combobox
                          id={field.name}
                          options={field.options ?? []}
                          value={String(values[field.name] ?? "")}
                          onChange={(v) => updateValue(field.name, v)}
                          placeholder={field.placeholder || "Select..."}
                        />
                      ) : (
                        <select
                          id={field.name}
                          value={String(values[field.name] ?? "")}
                          onChange={(e) => updateValue(field.name, e.target.value)}
                          required={field.required}
                          className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                        >
                          <option value="">Select...</option>
                          {field.options?.map((opt) => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                          ))}
                        </select>
                      )
                    ) : field.type === "textarea" ? (
                      <Textarea
                        id={field.name}
                        value={String(values[field.name] ?? "")}
                        onChange={(e) => updateValue(field.name, e.target.value)}
                        placeholder={field.placeholder}
                        required={field.required}
                        rows={3}
                      />
                    ) : (
                      <Input
                        id={field.name}
                        type={field.type || "text"}
                        value={field.type === "number" ? (values[field.name] === "" || values[field.name] === undefined ? "" : String(values[field.name])) : String(values[field.name] ?? "")}
                        onChange={(e) => updateValue(field.name, field.type === "number" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value)}
                        placeholder={field.placeholder || (field.type === "number" ? "0" : undefined)}
                        required={field.required}
                        min={field.min}
                        step={field.step}
                      />
                    )}
                  </>
                )}
              </div>
            ))}
          </div>

          {error && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-sm text-red-400">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              {error}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? <><Loader2 className="h-4 w-4 animate-spin mr-1.5" />Saving...</> : submitLabel ?? (isEdit ? "Update" : "Create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
