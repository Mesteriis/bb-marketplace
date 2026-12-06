// Renders every page of a PDF to PNG with macOS PDFKit (a renderer other than the pdf.js the tests read text with).
// Usage: swift render-pages.swift <file.pdf> <out-prefix> — writes <out-prefix>-<page>.png at 144 dpi.
import AppKit
import PDFKit

let arguments = CommandLine.arguments
guard arguments.count == 3, let document = PDFDocument(url: URL(fileURLWithPath: arguments[1])) else {
  FileHandle.standardError.write("usage: render-pages <file.pdf> <out-prefix>\n".data(using: .utf8)!)
  exit(2)
}
for index in 0..<document.pageCount {
  guard let page = document.page(at: index) else { continue }
  let bounds = page.bounds(for: .mediaBox)
  let scale: CGFloat = 2
  let width = Int(bounds.width * scale), height = Int(bounds.height * scale)
  guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { exit(1) }
  context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  context.scaleBy(x: scale, y: scale)
  page.draw(with: .mediaBox, to: context)
  guard let image = context.makeImage() else { exit(1) }
  let rep = NSBitmapImageRep(cgImage: image)
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(arguments[2])-\(index + 1).png"))
}
