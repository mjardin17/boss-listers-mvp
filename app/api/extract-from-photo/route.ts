import { NextRequest, NextResponse } from "next/server";
import type { ProductInfo, ExtractResponse } from "../../../types/photo-workflow";
import { withSession } from "../../../lib/requireSessionApp";
import { extractProductFromPhoto } from "../../../lib/photoProductExtract";

async function POST_handler(request: NextRequest): Promise<NextResponse> {
  try {
    const formData = await request.formData();
    const photoFile = formData.get("photo");

    if (!photoFile || !(photoFile instanceof File)) {
      return NextResponse.json(
        { success: false, error: "No photo provided" },
        { status: 400 }
      );
    }

    // Convert file to base64
    const buffer = await photoFile.arrayBuffer();
    const base64 = Buffer.from(buffer).toString("base64");
    const mimeType = photoFile.type || "image/jpeg";

    const productInfo: ProductInfo = await extractProductFromPhoto({ base64, mimeType });

    const result: ExtractResponse = {
      success: true,
      data: productInfo,
    };

    return NextResponse.json(result);
  } catch (error) {
    console.error("Extract error:", error);
    return NextResponse.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to extract product information",
      },
      { status: 500 }
    );
  }
}

export const POST = withSession(POST_handler);
