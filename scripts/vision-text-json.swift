import AppKit
import Foundation
import Vision

struct Box: Codable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct Observation: Codable {
  let text: String
  let confidence: Float
  let box: Box
}

struct ImageResult: Codable {
  let path: String
  let observations: [Observation]
  let error: String?
}

func recognize(_ path: String) -> ImageResult {
  guard
    let image = NSImage(contentsOfFile: path),
    let data = image.tiffRepresentation,
    let bitmap = NSBitmapImageRep(data: data),
    let cgImage = bitmap.cgImage
  else {
    return ImageResult(path: path, observations: [], error: "image_unreadable")
  }

  var output: [Observation] = []
  let request = VNRecognizeTextRequest { request, error in
    guard error == nil, let results = request.results as? [VNRecognizedTextObservation] else { return }
    output = results.compactMap { observation in
      guard let candidate = observation.topCandidates(1).first else { return nil }
      let rect = observation.boundingBox
      return Observation(
        text: candidate.string,
        confidence: candidate.confidence,
        box: Box(x: rect.origin.x, y: rect.origin.y, width: rect.width, height: rect.height)
      )
    }
  }
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  request.recognitionLanguages = ["zh-Hans", "en-US"]
  request.minimumTextHeight = 0.008

  do {
    try VNImageRequestHandler(cgImage: cgImage, orientation: .up).perform([request])
    return ImageResult(path: path, observations: output, error: nil)
  } catch {
    return ImageResult(path: path, observations: [], error: String(describing: error))
  }
}

let results = CommandLine.arguments.dropFirst().map(recognize)
let encoder = JSONEncoder()
encoder.outputFormatting = [.withoutEscapingSlashes]
FileHandle.standardOutput.write(try encoder.encode(results))
