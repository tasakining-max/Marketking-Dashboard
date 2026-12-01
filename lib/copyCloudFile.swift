// Copies an online-only OneDrive file to a local path, downloading it first.
// Background (launchd) processes aren't allowed to download online-only files
// on read by default (they see empty bytes), so this turns that on for itself.
import Foundation
let args = CommandLine.arguments
guard args.count == 3 else { FileHandle.standardError.write("usage: copyCloudFile <src> <dst>\n".data(using: .utf8)!); exit(2) }
_ = setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_PROCESS, IOPOL_MATERIALIZE_DATALESS_FILES_ON)
do {
  let data = try Data(contentsOf: URL(fileURLWithPath: args[1]))
  try data.write(to: URL(fileURLWithPath: args[2]))
} catch { FileHandle.standardError.write("\(args[1]): \(error)\n".data(using: .utf8)!); exit(1) }
