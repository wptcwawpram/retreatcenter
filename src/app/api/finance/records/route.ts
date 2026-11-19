import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { actorHeaders } from "@/lib/audit";

async function getAuthUser() {
  const cookieStore = await cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { cookies: { getAll: () => cookieStore.getAll(), setAll: (c) => { try { c.forEach(({ name, value, options }) => cookieStore.set(name, value, options)); } catch {} } } },
  );
  const { data: { user } } = await supabase.auth.getUser();
  return user;
}

function serviceClient(actorId?: string | null) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { cookies: { getAll: () => [], setAll: () => {} }, global: { headers: actorHeaders(actorId) } },
  );
}

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json();
    const supabase = serviceClient(user?.id);

    const amount = Number(body.amount);
    if (!amount || amount <= 0) {
      return NextResponse.json({ error: "Valid amount is required" }, { status: 400 });
    }

    // Insert finance record — try with new columns, fall back if migration not run yet
    const baseRecord = {
      type: body.type,
      category: body.category,
      description: body.description,
      amount,
      date: body.date || new Date().toISOString().split("T")[0],
      recorded_by: user.id,
      booking_id: body.booking_id || null,
    };

    let data;
    const fullRecord = {
      ...baseRecord,
      account_id: body.account_id || null,
      category_id: body.category_id || null,
      reference: body.reference || null,
      payment_method: body.payment_method || null,
    };

    const { data: d1, error: e1 } = await supabase
      .from("finance_records")
      .insert(fullRecord)
      .select()
      .single();

    if (e1 && e1.message?.includes("column")) {
      const { data: d2, error: e2 } = await supabase
        .from("finance_records")
        .insert(baseRecord)
        .select()
        .single();
      if (e2) throw e2;
      data = d2;
    } else if (e1) {
      throw e1;
    } else {
      data = d1;
    }

    // Update account balance if an account is specified
    if (body.account_id) {
      const { data: account } = await supabase
        .from("finance_accounts")
        .select("balance")
        .eq("id", body.account_id)
        .single();

      if (account) {
        const currentBalance = Number(account.balance);
        const newBalance = body.type === "INCOME"
          ? currentBalance + amount
          : currentBalance - amount;

        await supabase
          .from("finance_accounts")
          .update({ balance: newBalance, updated_at: new Date().toISOString() })
          .eq("id", body.account_id);
      }
    }

    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("Create finance record error:", error);
    return NextResponse.json({ error: "Failed to create record" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json();
    const { id, ...updates } = body;
    if (!id) return NextResponse.json({ error: "Record ID required" }, { status: 400 });

    const supabase = serviceClient(user?.id);

    // If account_id is changing, adjust balances on old and new accounts
    if ("account_id" in updates) {
      const { data: oldRecord } = await supabase
        .from("finance_records")
        .select("account_id, amount, type")
        .eq("id", id)
        .single();

      if (oldRecord) {
        const amount = Number(oldRecord.amount);
        const delta = oldRecord.type === "INCOME" ? amount : -amount;

        // Remove from old account
        if (oldRecord.account_id) {
          const { data: oldAcct } = await supabase
            .from("finance_accounts")
            .select("balance")
            .eq("id", oldRecord.account_id)
            .single();
          if (oldAcct) {
            await supabase
              .from("finance_accounts")
              .update({ balance: Number(oldAcct.balance) - delta, updated_at: new Date().toISOString() })
              .eq("id", oldRecord.account_id);
          }
        }

        // Add to new account
        if (updates.account_id) {
          const { data: newAcct } = await supabase
            .from("finance_accounts")
            .select("balance")
            .eq("id", updates.account_id)
            .single();
          if (newAcct) {
            await supabase
              .from("finance_accounts")
              .update({ balance: Number(newAcct.balance) + delta, updated_at: new Date().toISOString() })
              .eq("id", updates.account_id);
          }
        }
      }
    }

    const { data, error } = await supabase
      .from("finance_records")
      .update(updates)
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;
    return NextResponse.json({ success: true, data });
  } catch (error) {
    console.error("Update finance record error:", error);
    return NextResponse.json({ error: "Failed to update record" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await getAuthUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = await request.json();
    if (!id) return NextResponse.json({ error: "Record ID required" }, { status: 400 });

    const supabase = serviceClient(user?.id);

    // Read the record first so we can reverse the account balance
    const { data: record, error: fetchError } = await supabase
      .from("finance_records")
      .select("account_id, amount, type")
      .eq("id", id)
      .single();

    if (fetchError) throw fetchError;

    // Reverse the account balance before deleting
    if (record?.account_id) {
      const { data: account } = await supabase
        .from("finance_accounts")
        .select("balance")
        .eq("id", record.account_id)
        .single();

      if (account) {
        const amount = Number(record.amount);
        // INCOME was added → subtract it back; EXPENSE was subtracted → add it back
        const newBalance = record.type === "INCOME"
          ? Number(account.balance) - amount
          : Number(account.balance) + amount;

        await supabase
          .from("finance_accounts")
          .update({ balance: newBalance, updated_at: new Date().toISOString() })
          .eq("id", record.account_id);
      }
    }

    const { error } = await supabase.from("finance_records").delete().eq("id", id);
    if (error) throw error;

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Delete finance record error:", error);
    return NextResponse.json({ error: "Failed to delete record" }, { status: 500 });
  }
}
