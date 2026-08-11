import SwiftUI
import WidgetKit
import AppIntents

private let appGroup = "group.com.budat.app"

struct BuoyEntry: TimelineEntry {
    let date: Date
    let stationName: String
    let heightFeet: Double?
    let period: Double?
    let direction: Double?
}

enum BuoySelection: String, AppEnum {
    case priority, nw, ne, hanalei, waimea, pauwela, barbers, hilo, lanai, sw, se

    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Buoy")
    static var caseDisplayRepresentations: [BuoySelection: DisplayRepresentation] = [
        .priority: "Priority Buoy", .nw: "NW Buoy", .ne: "NE Buoy",
        .hanalei: "Hanalei", .waimea: "Waimea Bay", .pauwela: "Pauwela",
        .barbers: "Barbers Pt", .hilo: "Hilo", .lanai: "Lanai",
        .sw: "SW Buoy", .se: "SE Buoy",
    ]

    var station: (id: String, name: String)? {
        switch self {
        case .priority: return nil
        case .nw: return ("51001", "NW BUOY")
        case .ne: return ("51000", "NE BUOY")
        case .hanalei: return ("51208", "HANALEI")
        case .waimea: return ("51201", "WAIMEA BAY")
        case .pauwela: return ("51205", "PAUWELA")
        case .barbers: return ("51212", "BARBERS PT")
        case .hilo: return ("51206", "HILO")
        case .lanai: return ("51213", "LANAI")
        case .sw: return ("51002", "SW BUOY")
        case .se: return ("51004", "SE BUOY")
        }
    }
}

struct BuoyWidgetConfigurationIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Choose Buoy"
    static var description = IntentDescription("Choose the buoy shown by this widget.")

    @Parameter(title: "Buoy", default: .priority)
    var buoy: BuoySelection

    func perform() async throws -> some IntentResult {
        .result()
    }
}

struct Provider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> BuoyEntry {
        BuoyEntry(date: .now, stationName: "PAUWELA", heightFeet: 6.2, period: 15, direction: 315)
    }

    func snapshot(for configuration: BuoyWidgetConfigurationIntent, in context: Context) async -> BuoyEntry {
        await entry(for: configuration)
    }

    func timeline(for configuration: BuoyWidgetConfigurationIntent, in context: Context) async -> Timeline<BuoyEntry> {
        let entry = await entry(for: configuration)
        let next = Calendar.current.date(byAdding: .minute, value: 15, to: .now)!
        return Timeline(entries: [entry], policy: .after(next))
    }

    private func entry(for configuration: BuoyWidgetConfigurationIntent) async -> BuoyEntry {
        let defaults = UserDefaults(suiteName: appGroup)
        let station = configuration.buoy.station ?? (
            defaults?.string(forKey: "priorityStationId") ?? "51205",
            defaults?.string(forKey: "priorityStationName") ?? "PAUWELA"
        )
        let reading = await fetchReading(stationId: station.0)
        return BuoyEntry(
            date: reading?.date ?? .now,
            stationName: station.1,
            heightFeet: reading?.height.map { $0 * 3.28084 },
            period: reading?.period,
            direction: reading?.direction
        )
    }
}

private struct Reading {
    let date: Date?
    let height: Double?
    let period: Double?
    let direction: Double?
}

private let compass: [String: Double] = [
    "N": 0, "NNE": 22.5, "NE": 45, "ENE": 67.5, "E": 90, "ESE": 112.5,
    "SE": 135, "SSE": 157.5, "S": 180, "SSW": 202.5, "SW": 225,
    "WSW": 247.5, "W": 270, "WNW": 292.5, "NW": 315, "NNW": 337.5,
]

private func fetchReading(stationId: String) async -> Reading? {
    guard let url = URL(string: "https://www.ndbc.noaa.gov/data/realtime2/\(stationId).spec"),
          let (data, response) = try? await URLSession.shared.data(from: url),
          (response as? HTTPURLResponse)?.statusCode == 200,
          let text = String(data: data, encoding: .utf8) else { return nil }
    let lines = text.split(whereSeparator: \.isNewline).map(String.init)
    guard lines.count > 2 else { return nil }
    let headers = lines[0].replacingOccurrences(of: "#", with: "").split(whereSeparator: \.isWhitespace).map(String.init)
    let values = lines[2].split(whereSeparator: \.isWhitespace).map(String.init)
    guard values.count >= headers.count else { return nil }
    let row = Dictionary(uniqueKeysWithValues: zip(headers, values))
    func number(_ key: String) -> Double? {
        guard let raw = row[key], raw != "MM", let value = Double(raw), value < 90 else { return nil }
        return value
    }
    var utcCalendar = Calendar(identifier: .gregorian)
    utcCalendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let observationDate = ["YY", "MM", "DD", "hh", "mm"].compactMap { row[$0].flatMap(Int.init) }
    let date = observationDate.count == 5
        ? utcCalendar.date(from: DateComponents(
            year: 2000 + observationDate[0],
            month: observationDate[1],
            day: observationDate[2],
            hour: observationDate[3],
            minute: observationDate[4]
        ))
        : nil
    return Reading(date: date, height: number("SwH"), period: number("SwP"), direction: row["SwD"].flatMap { compass[$0] })
}

struct BuoyWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: BuoyEntry

    private var height: String { entry.heightFeet.map { String(format: "%.1fft", $0) } ?? "--" }
    private var compactHeight: String { entry.heightFeet.map { String(format: "%.1f′", $0) } ?? "--" }
    private var period: String { entry.period.map { "\(Int($0.rounded()))s" } ?? "--" }
    private var degrees: String { entry.direction.map { "\(Int($0.rounded()))°" } ?? "--°" }

    var body: some View {
        if family == .accessoryInline {
            Text("\(entry.stationName)  \(height) @ \(period)  \(degrees)")
        } else if family == .accessoryRectangular {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(entry.stationName)
                        .font(.caption.bold())
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    Text(entry.date, style: .time)
                        .font(.caption2.monospacedDigit())
                        .lineLimit(1)
                }
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(compactHeight)
                        .font(.system(size: 27, weight: .bold, design: .rounded).monospacedDigit())
                    Text(period)
                        .font(.system(size: 18, weight: .semibold, design: .rounded).monospacedDigit())
                    Spacer(minLength: 1)
                    Image(systemName: "arrow.up")
                        .font(.system(size: 15, weight: .bold))
                        .rotationEffect(.degrees((entry.direction ?? 180) + 180))
                    Text(degrees)
                        .font(.system(size: 18, weight: .semibold, design: .rounded).monospacedDigit())
                }
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            }
            .widgetURL(URL(string: "budat1://"))
        } else if family == .accessoryCircular {
            ZStack {
                AccessoryWidgetBackground()
                ViewThatFits(in: .vertical) {
                    VStack(spacing: 0) {
                        HStack(spacing: 2) {
                            Text(String(entry.stationName.prefix(1)))
                                .font(.system(size: 12, weight: .heavy, design: .rounded))
                            Image(systemName: "arrow.up")
                                .font(.system(size: 9, weight: .bold))
                                .rotationEffect(.degrees((entry.direction ?? 180) + 180))
                        }
                        Text(compactHeight)
                            .font(.system(size: 14, weight: .heavy, design: .rounded).monospacedDigit())
                        Text(period)
                            .font(.system(size: 8, weight: .semibold, design: .rounded).monospacedDigit())
                    }
                    VStack(spacing: 1) {
                        HStack(spacing: 2) {
                            Text(String(entry.stationName.prefix(1)))
                                .font(.system(size: 13, weight: .heavy, design: .rounded))
                            Image(systemName: "arrow.up")
                                .font(.system(size: 10, weight: .bold))
                                .rotationEffect(.degrees((entry.direction ?? 180) + 180))
                        }
                        Text(compactHeight)
                            .font(.system(size: 16, weight: .heavy, design: .rounded).monospacedDigit())
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .padding(2)
            }
            .widgetURL(URL(string: "budat1://"))
        } else {
            HStack(spacing: 5) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.stationName)
                        .font(.system(size: 18, weight: .bold, design: .rounded))
                        .lineLimit(1)
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text(height)
                            .font(.system(size: 50, weight: .bold, design: .rounded).monospacedDigit())
                        Text(period)
                            .font(.system(size: 34, weight: .semibold, design: .rounded).monospacedDigit())
                    }
                    .lineLimit(1)
                }
                HStack(alignment: .center, spacing: 2) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 32, weight: .bold))
                        .rotationEffect(.degrees((entry.direction ?? 180) + 180))
                    Text(degrees)
                        .font(.system(size: 34, weight: .semibold, design: .rounded).monospacedDigit())
                }
                .fixedSize()
            }
            .widgetURL(URL(string: "budat1://"))
        }
    }
}

extension View {
    @ViewBuilder
    func budatWidgetBackground() -> some View {
        if #available(iOS 17.0, *) {
            self.containerBackground(.fill.tertiary, for: .widget)
        } else {
            self
        }
    }
}

struct widget: Widget {
    let kind = "BUDATPriorityBuoy"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: kind, intent: BuoyWidgetConfigurationIntent.self, provider: Provider()) { entry in
            BuoyWidgetView(entry: entry)
                .budatWidgetBackground()
        }
        .configurationDisplayName("BUDAT Buoy")
        .description("Current NOAA height, period, and direction for the buoy you choose.")
        .supportedFamilies([.accessoryInline, .accessoryRectangular, .accessoryCircular, .systemSmall])
    }
}
