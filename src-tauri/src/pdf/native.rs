use objc2_core_foundation::{CFData, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGBitmapContextCreate, CGColorSpace, CGContext, CGDataProvider, CGImageAlphaInfo, CGPDFBox, CGPDFDocument, CGPDFPage};

const INVALID: &str = "This PDF is damaged or cannot be read.";
const UNDRAWABLE: &str = "This PDF page cannot be drawn.";
const MAX_SIDE: f64 = 1600.0;

/// Draw only the requested page from memory. No PDF action, link or embedded viewer is activated.
 pub(super) fn rasterize(bytes: &[u8], number: usize) -> Result<(Vec<u8>, usize), &'static str> {
    if !bytes.starts_with(b"%PDF-") || bytes.len() > 2 * 1024 * 1024 { return Err(INVALID); }
    let data = CFData::from_bytes(bytes);
    let source = CGDataProvider::with_cf_data(Some(&data)).ok_or(INVALID)?;
    let doc = CGPDFDocument::with_provider(Some(&source)).ok_or(INVALID)?;
    if !CGPDFDocument::is_unlocked(Some(&doc)) { return Err("This PDF is password protected."); }
    let count = CGPDFDocument::number_of_pages(Some(&doc));
    if !(1..=count).contains(&number) { return Err(INVALID); }
    let page = CGPDFDocument::page(Some(&doc), number).ok_or(INVALID)?;
    let crop = CGPDFPage::box_rect(Some(&page), CGPDFBox::CropBox);
    let (mut w, mut h) = (crop.size.width, crop.size.height);
    if ![w,h].iter().all(|n| n.is_finite() && *n > 0.0) { return Err(UNDRAWABLE); }
    if CGPDFPage::rotation_angle(Some(&page)) % 180 != 0 { std::mem::swap(&mut w, &mut h); }
    let longest = w.max(h);
    let width = (w / longest * MAX_SIDE).round().max(1.0) as usize;
    let height = (h / longest * MAX_SIDE).round().max(1.0) as usize;
    let rect = CGRect::new(CGPoint::new(0., 0.), CGSize::new(width as f64, height as f64));
    let rgb = CGColorSpace::new_device_rgb().ok_or(UNDRAWABLE)?;
    let mut pixels = vec![255u8; width * height * 4];
    // The bitmap borrows this exact RGBA buffer until the context is dropped, before PNG encoding.
    let ctx = unsafe { CGBitmapContextCreate(pixels.as_mut_ptr().cast(), width, height, 8, width * 4, Some(&rgb), CGImageAlphaInfo::PremultipliedLast.0) }.ok_or(UNDRAWABLE)?;
    CGContext::concat_ctm(Some(&ctx), CGPDFPage::drawing_transform(Some(&page), CGPDFBox::CropBox, rect, 0, true));
    CGContext::draw_pdf_page(Some(&ctx), Some(&page));
    drop(ctx);

    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgba);
    let mut writer = encoder.write_header().map_err(|_| UNDRAWABLE)?;
    writer.write_image_data(&pixels).map_err(|_| UNDRAWABLE)?;
    writer.finish().map_err(|_| UNDRAWABLE)?;
    Ok((png, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn document() -> Vec<u8> {
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 5 0 R >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Rotate 90 /Contents 5 0 R >>",
            "<< /Length 23 >>\nstream\n1 0 0 rg 0 0 50 50 re f\nendstream",
        ];
        let mut pdf = String::from("%PDF-1.4\n");
        let mut offsets = vec![];
        for (index, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
        }
        let xref = pdf.len();
        pdf.push_str("xref\n0 6\n0000000000 65535 f \n");
        for offset in offsets {
            pdf.push_str(&format!("{offset:010} 00000 n \n"));
        }
        pdf.push_str(&format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"));
        pdf.into_bytes()
    }

    #[test]
    fn rasterizes_pages_and_rotation() {
        for page in [1, 2] {
            let result = rasterize(&document(), page).unwrap();
            assert_eq!(result.1, 2);
            let decoder = png::Decoder::new(std::io::Cursor::new(result.0));
            let mut reader = decoder.read_info().unwrap();
            let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
            let info = reader.next_frame(&mut pixels).unwrap();
            assert_eq!(info.width, info.height * 2);
            assert!(info.width <= 1600);
            assert!(pixels.chunks_exact(4).any(|rgba| rgba == [255, 0, 0, 255]));
        }
    }

    #[test]
    fn rejects_corrupt_and_missing_pages() {
        assert!(rasterize(b"%PDF-not a document", 1).is_err());
        assert!(rasterize(&document(), 0).is_err());
        assert!(rasterize(&document(), 3).is_err());
    }
}
