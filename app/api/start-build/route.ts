import { NextRequest, NextResponse } from 'next/server';
import { BuildRequest } from '@/lib/build/types';
import { generateFreeHub, GenerationError } from '@/lib/build/generateFreeHub';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { syncAuthUserProfile } from '@/lib/build/storage';

type StartBuildRequestBody = Partial<BuildRequest> & {
  adminName?: string;
  adminPassword?: string;
  iconUrl?: string | null;
  iconDataUrl?: string | null;
};

async function fileToDataUrl(file: File): Promise<string> {
  const bytes = Buffer.from(await file.arrayBuffer());
  const mimeType = file.type || 'application/octet-stream';
  return `data:${mimeType};base64,${bytes.toString('base64')}`;
}

function isValidAdminEmail(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized.length >= 5 &&
    normalized.length <= 100 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
  );
}

function isValidAdminPassword(value: string): boolean {
  return value.length >= 6 && value.length <= 64;
}

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const adminSupabase = createAdminClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Please sign in with Google first.',
        },
        { status: 401 },
      );
    }

    try {
      await syncAuthUserProfile(supabase, user);
    } catch (profileError) {
      console.error('NDJC start-build: failed to sync profile', profileError);
    }

    const contentType = request.headers.get('content-type') || '';

    let appName = '';
    let moduleId = 'feature-showcase';
    let uiPackId = 'ui-pack-showcase-greenpink';
    let iconUrl: string | null = null;
    let iconDataUrl: string | null = null;
    let adminName = '';
    let adminPassword = '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();

      appName = String(formData.get('appName') || '').trim();
      moduleId = String(formData.get('module') || 'feature-showcase').trim();
      uiPackId = String(formData.get('uiPack') || 'ui-pack-showcase-greenpink').trim();
      iconUrl = String(formData.get('iconUrl') || '').trim() || null;
      adminName = String(formData.get('adminName') || '').trim().toLowerCase();
      adminPassword = String(formData.get('adminPassword') || '');

      const iconFile = formData.get('iconFile');
      if (iconFile instanceof File && iconFile.size > 0) {
        iconDataUrl = await fileToDataUrl(iconFile);
      }
    } else {
      const body = (await request.json()) as StartBuildRequestBody;

      appName = (body.appName || '').trim();
      moduleId = (body.module || 'feature-showcase').trim();
      uiPackId = (body.uiPack || 'ui-pack-showcase-greenpink').trim();
      iconUrl = body.iconUrl || null;
      iconDataUrl = body.iconDataUrl || null;
      adminName = (body.adminName || '').trim().toLowerCase();
      adminPassword = body.adminPassword || '';
    }

    if (!appName) {
      return NextResponse.json(
        {
          ok: false,
          error: 'appName is required.',
        },
        { status: 400 },
      );
    }

    if (!adminName) {
      return NextResponse.json(
        {
          ok: false,
          error: 'adminName is required.',
        },
        { status: 400 },
      );
    }

    if (!isValidAdminEmail(adminName)) {
      return NextResponse.json(
        {
          ok: false,
          error: 'adminName must be a valid email address between 5 and 100 characters.',
        },
        { status: 400 },
      );
    }

    if (!adminPassword) {
      return NextResponse.json(
        {
          ok: false,
          error: 'adminPassword is required.',
        },
        { status: 400 },
      );
    }

    if (!isValidAdminPassword(adminPassword)) {
      return NextResponse.json(
        {
          ok: false,
          error: 'adminPassword must be between 6 and 64 characters.',
        },
        { status: 400 },
      );
    }

    const result = await generateFreeHub(adminSupabase, user, {
      appName, module: moduleId, uiPack: uiPackId, plan: "free",
      iconUrl, iconDataUrl, adminName, adminPassword,
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to start build.',
      },
      { status: error instanceof GenerationError ? error.status : 500 },
    );
  }
}
