import CoreLocation
import Foundation

struct Result: Codable {
  let provider: String
  let administrativeArea: String?
  let city: String?
  let district: String?
  let road: String?
  let streetNumber: String?
  let name: String?
  let error: String?
}

guard CommandLine.arguments.count == 3,
      let latitude = Double(CommandLine.arguments[1]),
      let longitude = Double(CommandLine.arguments[2]) else {
  let result = Result(provider: "apple-geocoder", administrativeArea: nil, city: nil, district: nil, road: nil, streetNumber: nil, name: nil, error: "invalid_coordinates")
  print(String(data: try! JSONEncoder().encode(result), encoding: .utf8)!)
  exit(0)
}

Task {
  do {
    let placemarks = try await CLGeocoder().reverseGeocodeLocation(
      CLLocation(latitude: latitude, longitude: longitude),
      preferredLocale: Locale(identifier: "zh_CN")
    )
    let mark = placemarks.first
    let result = Result(
      provider: "apple-geocoder",
      administrativeArea: mark?.administrativeArea,
      city: mark?.locality,
      district: mark?.subLocality,
      road: mark?.thoroughfare,
      streetNumber: mark?.subThoroughfare,
      name: mark?.name,
      error: mark == nil ? "no_result" : nil
    )
    print(String(data: try JSONEncoder().encode(result), encoding: .utf8)!)
  } catch {
    let result = Result(provider: "apple-geocoder", administrativeArea: nil, city: nil, district: nil, road: nil, streetNumber: nil, name: nil, error: String(describing: error))
    print(String(data: try! JSONEncoder().encode(result), encoding: .utf8)!)
  }
  exit(0)
}
RunLoop.main.run()
