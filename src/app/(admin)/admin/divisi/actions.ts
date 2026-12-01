"use server";

import { revalidatePath } from "next/cache";
import { logAudit } from "@/lib/audit";
import { requireSuperadmin } from "@/lib/auth";
import { createSupabaseAdmin } from "@/lib/supabase/server";
import { divisiSchema } from "@/lib/validators";

export interface DivisiActionResult {
  ok: boolean;
  error?: string;
}

const KONTAK_PERSON_JABATAN = "Kontak Person Divisi";

async function syncDivisiContactToPenerima(
  db: ReturnType<typeof createSupabaseAdmin>,
  divisi: {
    id: string;
    nama: string;
    kontakNama: string;
    kontakWa: string;
    isActive: boolean;
  }
) {
  if (!divisi.kontakNama.trim() || !divisi.kontakWa.trim()) return;

  // Check if an existing Kontak Person Divisi entry exists for this division
  const { data: existingCp } = await db
    .from("penerima")
    .select("id")
    .eq("divisi_id", divisi.id)
    .eq("jabatan", KONTAK_PERSON_JABATAN)
    .is("deleted_at", null)
    .limit(1)
    .maybeSingle();

  const nowIso = new Date().toISOString();

  if (existingCp) {
    await db
      .from("penerima")
      .update({
        nama: divisi.kontakNama,
        divisi: divisi.nama,
        no_wa: divisi.kontakWa,
        is_active: divisi.isActive,
        updated_at: nowIso,
      })
      .eq("id", existingCp.id);
    return;
  }

  // Insert as selectable recipient so other divisions can send dispositions directly to this division's contact person
  await db.from("penerima").insert({
    nama: divisi.kontakNama,
    jabatan: KONTAK_PERSON_JABATAN,
    divisi: divisi.nama,
    divisi_id: divisi.id,
    no_wa: divisi.kontakWa,
    is_active: divisi.isActive,
  });
}

export async function createDivisiAction(input: {
  nama: string;
  kode: string;
  kontakNama: string;
  kontakWa: string;
  isActive: boolean;
}): Promise<DivisiActionResult> {
  const admin = await requireSuperadmin();
  const parsed = divisiSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message || "Data divisi tidak valid.",
    };
  }

  const db = createSupabaseAdmin();
  const { data: created, error } = await db
    .from("divisi")
    .insert({
      nama: parsed.data.nama,
      kode: parsed.data.kode,
      kontak_nama: parsed.data.kontakNama,
      kontak_wa: parsed.data.kontakWa,
      is_active: parsed.data.isActive,
    })
    .select("id, nama, kode")
    .single();

  if (error || !created) {
    const isDuplicate = error?.code === "23505";
    return {
      ok: false,
      error: isDuplicate
        ? "Nama atau kode divisi sudah dipakai. Gunakan kode yang berbeda."
        : "Gagal menyimpan divisi baru.",
    };
  }

  await syncDivisiContactToPenerima(db, {
    id: created.id,
    nama: created.nama,
    kontakNama: parsed.data.kontakNama,
    kontakWa: parsed.data.kontakWa,
    isActive: parsed.data.isActive,
  });

  await logAudit({
    actorId: admin.id,
    actorEmail: admin.email,
    divisiId: created.id,
    eventType: "DIVISI_CREATED",
    eventData: { nama: created.nama, kode: created.kode },
  });

  revalidatePath("/admin/divisi");
  revalidatePath("/admin/akun");
  revalidatePath("/admin/penerima");
  revalidatePath("/admin/surat/baru");
  return { ok: true };
}

export async function updateDivisiAction(
  id: string,
  input: {
    nama: string;
    kode: string;
    kontakNama: string;
    kontakWa: string;
    isActive: boolean;
  }
): Promise<DivisiActionResult> {
  const admin = await requireSuperadmin();
  const parsed = divisiSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message || "Data divisi tidak valid.",
    };
  }

  const db = createSupabaseAdmin();
  const { data: updated, error } = await db
    .from("divisi")
    .update({
      nama: parsed.data.nama,
      kode: parsed.data.kode,
      kontak_nama: parsed.data.kontakNama,
      kontak_wa: parsed.data.kontakWa,
      is_active: parsed.data.isActive,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select("id, nama, kode")
    .single();

  if (error || !updated) {
    const isDuplicate = error?.code === "23505";
    return {
      ok: false,
      error: isDuplicate
        ? "Nama atau kode divisi sudah digunakan divisi lain."
        : "Gagal memperbarui data divisi.",
    };
  }

  await db
    .from("penerima")
    .update({ divisi: updated.nama })
    .eq("divisi_id", updated.id);

  await syncDivisiContactToPenerima(db, {
    id: updated.id,
    nama: updated.nama,
    kontakNama: parsed.data.kontakNama,
    kontakWa: parsed.data.kontakWa,
    isActive: parsed.data.isActive,
  });

  await logAudit({
    actorId: admin.id,
    actorEmail: admin.email,
    divisiId: updated.id,
    eventType: "DIVISI_UPDATED",
    eventData: { nama: updated.nama, kode: updated.kode },
  });

  revalidatePath("/admin/divisi");
  revalidatePath("/admin/akun");
  revalidatePath("/admin/penerima");
  revalidatePath("/admin/surat");
  revalidatePath("/admin/surat/baru");
  return { ok: true };
}

export async function toggleDivisiActiveAction(
  id: string,
  isActive: boolean
): Promise<DivisiActionResult> {
  const admin = await requireSuperadmin();
  const db = createSupabaseAdmin();

  const { data: updated, error } = await db
    .from("divisi")
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("id, nama, kode")
    .single();

  if (error || !updated) {
    return { ok: false, error: "Gagal mengubah status divisi." };
  }

  await db
    .from("penerima")
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq("divisi_id", id)
    .eq("jabatan", KONTAK_PERSON_JABATAN)
    .is("deleted_at", null);

  await logAudit({
    actorId: admin.id,
    actorEmail: admin.email,
    divisiId: updated.id,
    eventType: "DIVISI_UPDATED",
    eventData: { nama: updated.nama, kode: updated.kode, isActive },
  });

  revalidatePath("/admin/divisi");
  revalidatePath("/admin/penerima");
  revalidatePath("/admin/surat/baru");
  return { ok: true };
}

export async function deleteDivisiAction(
  id: string
): Promise<DivisiActionResult> {
  const admin = await requireSuperadmin();
  const db = createSupabaseAdmin();

  const [suratCount, otherPenerimaCount, profileCount] = await Promise.all([
    db
      .from("surat")
      .select("id", { count: "exact", head: true })
      .eq("divisi_id", id),
    db
      .from("penerima")
      .select("id", { count: "exact", head: true })
      .eq("divisi_id", id)
      .neq("jabatan", KONTAK_PERSON_JABATAN)
      .is("deleted_at", null),
    db
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("divisi_id", id),
  ]);

  if ((suratCount.count ?? 0) > 0) {
    return {
      ok: false,
      error:
        "Divisi ini sudah memiliki riwayat surat sehingga tidak bisa dihapus permanen. Gunakan tombol Nonaktif saja.",
    };
  }
  if ((otherPenerimaCount.count ?? 0) > 0 || (profileCount.count ?? 0) > 0) {
    return {
      ok: false,
      error:
        "Masih ada admin atau penerima aktif di divisi ini. Pindahkan atau hapus mereka terlebih dahulu, atau nonaktifkan divisi ini.",
    };
  }

  // Check if auto-created Kontak Person Divisi already received dispositions
  const { data: cpRow } = await db
    .from("penerima")
    .select("id")
    .eq("divisi_id", id)
    .eq("jabatan", KONTAK_PERSON_JABATAN)
    .is("deleted_at", null)
    .maybeSingle();

  if (cpRow) {
    const { count: cpDispCount } = await db
      .from("disposisi")
      .select("id", { count: "exact", head: true })
      .eq("penerima_id", cpRow.id);

    if ((cpDispCount ?? 0) > 0) {
      return {
        ok: false,
        error:
          "Kontak person divisi ini sudah pernah menerima disposisi sehingga divisi tidak bisa dihapus permanen. Gunakan tombol Nonaktif saja.",
      };
    }

    await db.from("penerima").delete().eq("id", cpRow.id);
  }

  const { data: existing } = await db
    .from("divisi")
    .select("id, nama, kode")
    .eq("id", id)
    .single();

  if (!existing) {
    return { ok: false, error: "Divisi tidak ditemukan." };
  }

  await db.from("penerima").update({ divisi_id: null }).eq("divisi_id", id);
  await db.from("audit_logs").update({ divisi_id: null }).eq("divisi_id", id);

  const { error } = await db.from("divisi").delete().eq("id", id);
  if (error) {
    return { ok: false, error: "Gagal menghapus divisi." };
  }

  await logAudit({
    actorId: admin.id,
    actorEmail: admin.email,
    eventType: "DIVISI_UPDATED",
    eventData: { nama: existing.nama, kode: existing.kode, deleted: true },
  });

  revalidatePath("/admin/divisi");
  revalidatePath("/admin/akun");
  revalidatePath("/admin/penerima");
  revalidatePath("/admin/surat/baru");
  return { ok: true };
}
