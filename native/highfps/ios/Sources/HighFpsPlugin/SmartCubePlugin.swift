// CubeVision のネイティブ版だけ: スマートキューブ（MoYu の WCU_MY3… など）と Bluetooth（CoreBluetooth）でつなぐ。
// WKWebView には Web Bluetooth がないので、ここは探す・つなぐ・書く・知らせを受けるだけ。暗号と読み方は JS（src/smartcube）。
// 知らせには受けた時刻 h（CACurrentMediaTime() の秒。ネイティブのカメラの撮影時刻と同じホストの時計）を添える（docs/native.md）
import Capacitor
import CoreBluetooth
import Foundation
import QuartzCore

@objc(SmartCubePlugin)
public class SmartCubePlugin: CAPPlugin, CAPBridgedPlugin, CBCentralManagerDelegate, CBPeripheralDelegate {
    public let identifier = "SmartCubePlugin"
    public let jsName = "SmartCube"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
    ]

    private let queue = DispatchQueue(label: "cubevision.smartcube")
    private var central: CBCentralManager?
    private var stateWaiters: [(CBManagerState) -> Void] = []

    private var prefixes: [String] = []
    private var found: [UUID: (peripheral: CBPeripheral, name: String, rssi: Int, manufacturer: String?)] = [:]

    private var peripheral: CBPeripheral?
    private var serviceUUID: CBUUID?
    private var readUUID: CBUUID?
    private var writeUUID: CBUUID?
    private var writeChar: CBCharacteristic?
    private var connectCall: CAPPluginCall?
    private var writeCalls: [CAPPluginCall] = []

    // CBCentralManager を作ると初めての時に許可を聞く。状態が決まるまで待つ
    private func withCentral(_ then: @escaping (CBCentralManager) -> Void) {
        queue.async {
            if self.central == nil {
                self.central = CBCentralManager(delegate: self, queue: self.queue)
            }
            let c = self.central!
            if c.state == .unknown || c.state == .resetting {
                self.stateWaiters.append { _ in then(c) }
            } else {
                then(c)
            }
        }
    }

    private static func stateName(_ s: CBManagerState) -> String {
        switch s {
        case .poweredOn: return "poweredOn"
        case .poweredOff: return "poweredOff"
        case .unauthorized: return "unauthorized"
        case .unsupported: return "unsupported"
        case .resetting: return "resetting"
        default: return "unknown"
        }
    }

    private static func hex(_ d: Data) -> String {
        d.map { String(format: "%02x", $0) }.joined()
    }

    private static func bytes(_ hex: String) -> Data? {
        var out = Data()
        var i = hex.startIndex
        while i < hex.endIndex {
            guard let j = hex.index(i, offsetBy: 2, limitedBy: hex.endIndex), let b = UInt8(hex[i..<j], radix: 16) else { return nil }
            out.append(b)
            i = j
        }
        return out
    }

    // ---- 探す ----

    @objc func scan(_ call: CAPPluginCall) {
        let prefixes = call.getArray("prefixes", String.self) ?? ["WCU_MY3"]
        let seconds = call.getDouble("seconds") ?? 4
        withCentral { c in
            guard c.state == .poweredOn else {
                return call.resolve(["devices": [], "state": Self.stateName(c.state)])
            }
            self.prefixes = prefixes
            self.found = [:]
            c.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
            self.queue.asyncAfter(deadline: .now() + seconds) {
                c.stopScan()
                let list: [[String: Any]] = self.found.values.map { f in
                    var d: [String: Any] = ["id": f.peripheral.identifier.uuidString, "name": f.name, "rssi": f.rssi]
                    if let m = f.manufacturer { d["manufacturer"] = m }
                    return d
                }
                call.resolve(["devices": list, "state": Self.stateName(c.state)])
            }
        }
    }

    public func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let w = stateWaiters
        stateWaiters = []
        for f in w { f(central.state) }
    }

    public func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? peripheral.name ?? ""
        guard prefixes.contains(where: { name.hasPrefix($0) }) else { return }
        let m = (advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data).map(Self.hex)
        let old = found[peripheral.identifier]
        found[peripheral.identifier] = (peripheral, name, RSSI.intValue, m ?? old?.manufacturer)
    }

    // ---- つなぐ ----

    @objc func connect(_ call: CAPPluginCall) {
        guard let idText = call.getString("id"), let id = UUID(uuidString: idText),
              let s = call.getString("service"), let r = call.getString("read"), let w = call.getString("write")
        else { return call.reject("id・service・read・write が要る") }
        withCentral { c in
            guard c.state == .poweredOn else { return self.finishConnect(error: "Bluetooth が使えません（\(Self.stateName(c.state))）", call: call) }
            guard let p = self.found[id]?.peripheral ?? c.retrievePeripherals(withIdentifiers: [id]).first else {
                return self.finishConnect(error: "キューブが見つかりません。もう一度探してください", call: call)
            }
            if let old = self.peripheral, old.identifier != p.identifier { c.cancelPeripheralConnection(old) }
            self.peripheral = p
            self.serviceUUID = CBUUID(string: s)
            self.readUUID = CBUUID(string: r)
            self.writeUUID = CBUUID(string: w)
            self.writeChar = nil
            self.connectCall = call
            p.delegate = self
            c.connect(p, options: nil)
            self.queue.asyncAfter(deadline: .now() + 15) {
                if self.connectCall === call {
                    c.cancelPeripheralConnection(p)
                    self.finishConnect(error: "つながりませんでした（15 秒）", call: call)
                }
            }
        }
    }

    private func finishConnect(error: String?, call: CAPPluginCall? = nil) {
        guard let call = call ?? connectCall else { return }
        if connectCall === call { connectCall = nil }
        if let e = error { call.reject(e) } else { call.resolve() }
    }

    public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices(serviceUUID.map { [$0] })
    }

    public func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        finishConnect(error: "つながりませんでした: \(error?.localizedDescription ?? "")")
    }

    public func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard peripheral.identifier == self.peripheral?.identifier else { return }
        if connectCall != nil { finishConnect(error: "切れました: \(error?.localizedDescription ?? "")") }
        writeChar = nil
        self.peripheral = nil
        for c in writeCalls { c.reject("切れました") }
        writeCalls = []
        notifyListeners("disconnected", data: ["reason": error?.localizedDescription ?? ""])
    }

    public func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard let svc = peripheral.services?.first(where: { $0.uuid == serviceUUID }) else {
            return finishConnect(error: "キューブのサービスがありません（違う機種？）")
        }
        peripheral.discoverCharacteristics([readUUID, writeUUID].compactMap { $0 }, for: svc)
    }

    public func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let chars = service.characteristics ?? []
        guard let rd = chars.first(where: { $0.uuid == readUUID }), let wr = chars.first(where: { $0.uuid == writeUUID }) else {
            return finishConnect(error: "読み書きの口がありません（違う機種？）")
        }
        writeChar = wr
        peripheral.setNotifyValue(true, for: rd)
    }

    public func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard characteristic.uuid == readUUID else { return }
        if let e = error { finishConnect(error: "知らせを受けられません: \(e.localizedDescription)") } else { finishConnect(error: nil) }
    }

    public func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        let h = CACurrentMediaTime()
        guard characteristic.uuid == readUUID, let v = characteristic.value else { return }
        notifyListeners("notify", data: ["x": Self.hex(v), "h": h])
    }

    // ---- 書く ----

    @objc func write(_ call: CAPPluginCall) {
        guard let text = call.getString("hex"), let data = Self.bytes(text) else { return call.reject("hex が要る") }
        queue.async {
            guard let p = self.peripheral, let w = self.writeChar else { return call.reject("つながっていません") }
            if w.properties.contains(.write) {
                self.writeCalls.append(call)
                p.writeValue(data, for: w, type: .withResponse)
            } else {
                p.writeValue(data, for: w, type: .withoutResponse)
                call.resolve()
            }
        }
    }

    public func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard !writeCalls.isEmpty else { return }
        let c = writeCalls.removeFirst()
        if let e = error { c.reject(e.localizedDescription) } else { c.resolve() }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        queue.async {
            if let p = self.peripheral { self.central?.cancelPeripheralConnection(p) }
            call.resolve()
        }
    }
}
