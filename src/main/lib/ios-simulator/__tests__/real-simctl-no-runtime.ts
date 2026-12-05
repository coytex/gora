/** A trimmed `xcrun simctl list -j` from a Mac with Xcode but no iOS runtime installed (devices exist, none usable). */
export const REAL_NO_RUNTIME = {
 "devicetypes": [
  {
   "productFamily": "iPhone",
   "bundlePath": "/Library/Developer/CoreSimulator/Profiles/DeviceTypes/iPhone 17 Pro.simdevicetype",
   "maxRuntimeVersion": 4294967295,
   "maxRuntimeVersionString": "65535.255.255",
   "identifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro",
   "modelIdentifier": "iPhone18,1",
   "minRuntimeVersionString": "26.0.0",
   "minRuntimeVersion": 1703936,
   "name": "iPhone 17 Pro"
  },
  {
   "productFamily": "iPhone",
   "bundlePath": "/Library/Developer/CoreSimulator/Profiles/DeviceTypes/iPhone 17 Pro Max.simdevicetype",
   "maxRuntimeVersion": 4294967295,
   "maxRuntimeVersionString": "65535.255.255",
   "identifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max",
   "modelIdentifier": "iPhone18,2",
   "minRuntimeVersionString": "26.0.0",
   "minRuntimeVersion": 1703936,
   "name": "iPhone 17 Pro Max"
  }
 ],
 "runtimes": [],
 "devices": {
  "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [
   {
    "availabilityError": "runtime profile not found using \"System\" match policy",
    "dataPath": "/Users/me/Library/Developer/CoreSimulator/Devices/320B1FFD-8804-4B62-85B0-51FC7E4F4E8D/data",
    "dataPathSize": 18337792,
    "logPath": "/Users/me/Library/Logs/CoreSimulator/320B1FFD-8804-4B62-85B0-51FC7E4F4E8D",
    "udid": "320B1FFD-8804-4B62-85B0-51FC7E4F4E8D",
    "isAvailable": false,
    "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro",
    "state": "Shutdown",
    "name": "iPhone 17 Pro"
   },
   {
    "availabilityError": "runtime profile not found using \"System\" match policy",
    "dataPath": "/Users/me/Library/Developer/CoreSimulator/Devices/C2B2ECB8-E2C1-4D04-8E5B-3DBEFA64C9E1/data",
    "dataPathSize": 18337792,
    "logPath": "/Users/me/Library/Logs/CoreSimulator/C2B2ECB8-E2C1-4D04-8E5B-3DBEFA64C9E1",
    "udid": "C2B2ECB8-E2C1-4D04-8E5B-3DBEFA64C9E1",
    "isAvailable": false,
    "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max",
    "state": "Shutdown",
    "name": "iPhone 17 Pro Max"
   },
   {
    "availabilityError": "runtime profile not found using \"System\" match policy",
    "dataPath": "/Users/me/Library/Developer/CoreSimulator/Devices/07A4D191-2EE7-4291-8E1D-736BEF8BDA7C/data",
    "dataPathSize": 18337792,
    "logPath": "/Users/me/Library/Logs/CoreSimulator/07A4D191-2EE7-4291-8E1D-736BEF8BDA7C",
    "udid": "07A4D191-2EE7-4291-8E1D-736BEF8BDA7C",
    "isAvailable": false,
    "deviceTypeIdentifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-17e",
    "state": "Shutdown",
    "name": "iPhone 17e"
   }
  ]
 },
 "pairs": {}
}
