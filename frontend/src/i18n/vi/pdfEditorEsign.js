// Vietnamese dictionary: PDF editor (/pdf), "E-sign" (Ký điện tử): the drawer and its flow,
// src/pages/pdfEditor/signing/esign/** without verify/ (that is pdfEditorEsignVerify.js), and the sentences the
// e-signed file prints (esignLabels.js: the certificate of signing, the foot line, the signature box).
// Keys are the exact English texts used in the source (t("...") / tk("...")); {placeholders} stay identical.
// A key that another slice already has is NOT repeated here (pdfEditorTools.js: Draw, Type it, Image, Sign,
// Signature, Copy ...; pdfEditorSign.js: Name, Saved signatures, Sign and download ...; pdfEditorEsignVerify.js:
// Certificate of signing, Document ID, Signer, Signing email, the methods ...).
// Glossary (BRIEF-ESIGN 2.1): "E-sign" = "Ký điện tử", "Certificate of signing" = "Chứng chỉ ký" (never
// "chứng thư số": that is the X.509 certificate of "Ký số"), "Signature box" = "Khung ký", "Document ID" =
// "Mã tài liệu", "Signer" = "Người ký", "Signing email" = "Email ký", "IP address of the signing device" =
// "IP máy ký", "Signed at" = "Thời điểm ký", "Verify" = "Kiểm tra"; "tệp" for a file; "fingerprint" (SHA-256)
// = "mã băm" everywhere (drawer, certificate, public page). The panel "Signatures" is "Chữ ký số": an e-sign
// sentence never sends the reader to "mục Chữ ký số" (an e-signature is not a digital one); it names the
// section "Chứng chỉ ký" in the panel with the shield icon.
export default {
  // ---- the tool and the drawer
  "E-sign": "Ký điện tử",
  "Cancel e-signing": "Hủy ký điện tử",
  "Cancel e-signing?": "Hủy ký điện tử?",
  "The signature you made will be discarded.": "Chữ ký bạn đã tạo sẽ bị hủy bỏ.",
  "The signed file has not been downloaded yet and will be discarded.": "Tệp đã ký chưa được tải xuống và sẽ bị hủy bỏ.",
  "The document is e-signed": "Tài liệu đã được ký điện tử",
  "Steps of e-signing": "Các bước ký điện tử",
  "Signature box": "Khung ký",

  // ---- step 1: the signer
  "Your signature goes into a box on a page, and a certificate of signing is added as the last page. The server keeps a record of it, so that the file can be checked against it later.":
    "Chữ ký của bạn được đặt trong khung ký trên trang, và chứng chỉ ký được thêm vào làm trang cuối. Máy chủ lưu lại bản ghi để sau này có thể đối chiếu tệp với bản ghi đó.",
  "Signer's name": "Họ tên người ký",
  "Verified": "Đã xác minh",
  "The email of the account you are signed in with. It cannot be changed here.": "Email của tài khoản bạn đang đăng nhập. Không thể thay đổi tại đây.",
  "Recorded on the server: the name above, the signing email, the time, the IP address of this device as the server sees it, and the browser and system you use. The document itself is not uploaded: only its fingerprint (a SHA-256 hash) is sent.":
    "Máy chủ sẽ ghi lại: họ tên ở trên, email ký, thời điểm ký, địa chỉ IP của máy này theo máy chủ ghi nhận, cùng trình duyệt và hệ điều hành bạn đang dùng. Bản thân tài liệu không được tải lên: chỉ gửi mã băm SHA-256 của tài liệu.",
  "You are not signed in, so the document cannot be e-signed here. Sign in again first: your document stays open.":
    "Bạn chưa đăng nhập nên không thể ký điện tử tài liệu tại đây. Hãy đăng nhập lại trước; tài liệu đang mở vẫn được giữ nguyên.",
  "Your account has no email address, so the document cannot be e-signed: the certificate of signing names the signing email. Add an email address to your profile first.":
    "Tài khoản của bạn chưa có địa chỉ email nên không thể ký điện tử: chứng chỉ ký phải ghi email ký. Hãy bổ sung địa chỉ email trong hồ sơ tài khoản trước.",
  "Type the signer's name.": "Hãy nhập họ tên người ký.",

  // ---- step 2: the signature
  "Saved": "Đã lưu",
  "Make the signature first: draw it, type it or choose an image.": "Hãy tạo chữ ký trước: vẽ, gõ tên hoặc chọn hình ảnh.",
  "Choose one of the saved signatures, or make a new one.": "Hãy chọn một chữ ký đã lưu hoặc tạo chữ ký mới.",

  // ---- step 3: the signature box
  "Signature box on page {number}": "Khung ký trên trang {number}",
  "Drag the box to move it, or drag its handles to resize it. Drag somewhere else on a page to draw a new one.":
    "Kéo khung ký để di chuyển hoặc kéo các điểm trên viền để đổi kích thước. Kéo ở chỗ khác trên trang để vẽ khung mới.",
  "Drag a box on a page where the signature should appear.": "Kéo một khung trên trang tại nơi chữ ký cần hiển thị.",
  "With the keyboard: choose a place below. The box is then selected: the arrow keys move it, with Shift in larger steps.":
    "Dùng bàn phím: chọn một vị trí bên dưới. Sau đó khung ký được chọn: dùng phím mũi tên để di chuyển, giữ Shift để di chuyển nhanh hơn.",
  "Show frame and details": "Hiện khung viền và thông tin ký",
  "A thin frame and small lines under the signature: who signed, the date and time, and the document ID.":
    "Một khung viền mảnh và các dòng chữ nhỏ dưới chữ ký: người ký, ngày giờ ký và mã tài liệu.",
  "The box is too small for its lines to be read easily. Make it larger.": "Khung ký quá nhỏ nên các dòng thông tin khó đọc. Hãy phóng to khung.",
  "Remove the box": "Xóa khung ký",
  "Place the signature box on a page.": "Hãy đặt khung ký lên một trang.",
  "The page of the signature box is no longer in the document. Place the box again.": "Trang có khung ký không còn trong tài liệu. Hãy đặt lại khung ký.",
  "The page of the signature box is no longer in the document. A new box was placed on page {number}: check its position.":
    "Trang có khung ký không còn trong tài liệu. Một khung ký mới đã được đặt trên trang {number}: hãy kiểm tra lại vị trí.",

  // ---- step 4: sign
  "Not placed yet": "Chưa đặt",
  "Its page is no longer in the document": "Trang của khung ký không còn trong tài liệu",
  "Preview of the signature box": "Xem trước khung ký",
  "This document carries a digital signature. It is not kept: an e-signed copy is a rewritten document.":
    "Tài liệu này có chữ ký số. Chữ ký số đó không được giữ lại: bản ký điện tử là một tài liệu được tạo lại.",
  "This document carries {count} digital signatures. They are not kept: an e-signed copy is a rewritten document.":
    "Tài liệu này có {count} chữ ký số. Các chữ ký số đó không được giữ lại: bản ký điện tử là một tài liệu được tạo lại.",
  "This file is protected with a password. The e-signed copy opens without one.": "Tệp này được bảo vệ bằng mật khẩu. Bản ký điện tử sẽ mở được mà không cần mật khẩu.",
  "Print the document ID at the foot of every page": "In mã tài liệu ở chân mỗi trang",
  "The file already carries the document ID of its first signing at the foot of every page.": "Tệp đã có mã tài liệu của lần ký đầu tiên ở chân mỗi trang.",
  "The signed file that waits holds the document as it was when you pressed Sign and download. The changes you made since are not in it.":
    "Tệp đã ký đang chờ chứa tài liệu như lúc bạn bấm Ký và tải xuống. Những thay đổi bạn thực hiện sau đó không có trong tệp.",
  "I agree to sign this document electronically.": "Tôi đồng ý ký điện tử tài liệu này.",
  "Tick the box to agree to sign electronically. Nothing is sent before that.": "Hãy đánh dấu ô đồng ý ký điện tử. Trước đó, chưa có gì được gửi đi.",
  "E-signing the document…": "Đang ký điện tử tài liệu…",
  "Preparing the document…": "Đang chuẩn bị tài liệu…",
  "Recording the signing on the server…": "Đang ghi nhận lượt ký trên máy chủ…",
  "Writing the certificate of signing…": "Đang tạo chứng chỉ ký…",
  "Confirming with the server…": "Đang xác nhận với máy chủ…",
  "Confirming the signing with the server…": "Đang xác nhận lượt ký với máy chủ…",

  // ---- what can go wrong
  "Your session has ended, so the e-signing was stopped and nothing was downloaded. Sign in again to e-sign the document.":
    "Phiên đăng nhập đã hết hạn nên việc ký điện tử đã dừng và chưa có tệp nào được tải xuống. Hãy đăng nhập lại để ký điện tử tài liệu.",
  "The document could not be prepared, so nothing was signed or downloaded. Your document is unchanged.":
    "Không thể chuẩn bị tài liệu nên chưa ký và chưa tải xuống gì. Tài liệu của bạn không thay đổi.",
  "The certificate of signing cannot be written in this version of the editor, so nothing was sent or downloaded. Reload the page and try again.":
    "Phiên bản trình chỉnh sửa này không tạo được chứng chỉ ký nên chưa gửi và chưa tải xuống gì. Hãy tải lại trang rồi thử lại.",
  "The server's answer does not belong to this document, so nothing was signed or downloaded.":
    "Phản hồi của máy chủ không khớp với tài liệu này nên chưa ký và chưa tải xuống gì.",
  "The signed file could not be written, so nothing was downloaded. Your document is unchanged.":
    "Không thể tạo tệp đã ký nên chưa tải xuống gì. Tài liệu của bạn không thay đổi.",
  "The server could not be reached, so nothing was signed or downloaded. Check the connection and try again.":
    "Không kết nối được với máy chủ nên chưa ký và chưa tải xuống gì. Hãy kiểm tra kết nối rồi thử lại.",
  "Your session has ended, so nothing was signed or downloaded. Sign in again, then e-sign the document.":
    "Phiên đăng nhập đã hết hạn nên chưa ký và chưa tải xuống gì. Hãy đăng nhập lại rồi ký điện tử tài liệu.",
  "The server refused to record this signing, so nothing was signed or downloaded.": "Máy chủ từ chối ghi nhận lượt ký này nên chưa ký và chưa tải xuống gì.",
  "This account has e-signed too many documents in the last hour. Nothing was signed or downloaded: try again later.":
    "Tài khoản này đã ký điện tử quá nhiều tài liệu trong một giờ qua. Chưa ký và chưa tải xuống gì; hãy thử lại sau.",
  "The server could not record this signing, so nothing was signed or downloaded. Try again later.":
    "Máy chủ không ghi nhận được lượt ký này nên chưa ký và chưa tải xuống gì. Hãy thử lại sau.",
  "The signed file is ready, but the server could not be reached to confirm it, so it was not downloaded. Check the connection, then choose Try again.":
    "Tệp đã ký đã sẵn sàng nhưng không kết nối được với máy chủ để xác nhận, nên chưa được tải xuống. Hãy kiểm tra kết nối rồi bấm Thử lại.",
  "The signed file is ready, but the server did not confirm it, so it was not downloaded. Choose Try again.":
    "Tệp đã ký đã sẵn sàng nhưng máy chủ chưa xác nhận, nên chưa được tải xuống. Hãy bấm Thử lại.",
  "The signed file is ready, but the server is busy and did not confirm it, so it was not downloaded. Wait a moment, then choose Try again.":
    "Tệp đã ký đã sẵn sàng nhưng máy chủ đang bận nên chưa xác nhận, vì vậy chưa được tải xuống. Hãy đợi một lát rồi bấm Thử lại.",
  "The server did not accept the signed file, so it was not downloaded. Sign again to make a new certificate of signing.":
    "Máy chủ không chấp nhận tệp đã ký nên tệp chưa được tải xuống. Hãy ký lại để tạo chứng chỉ ký mới.",
  "Your session has ended before the server confirmed the signed file, so it was not downloaded. Sign in again, then e-sign the document again.":
    "Phiên đăng nhập đã hết hạn trước khi máy chủ xác nhận tệp đã ký, nên tệp chưa được tải xuống. Hãy đăng nhập lại rồi ký điện tử lại tài liệu.",

  // ---- the result
  "E-signed and downloaded": "Đã ký điện tử và tải xuống",
  "Downloaded file": "Tệp đã tải xuống",
  "The ID is selected: press Ctrl+C to copy it.": "Mã đã được chọn: nhấn Ctrl+C để sao chép.",
  "The certificate of signing is the last page of the file. It can be checked with this file and its document ID: without an account at the address printed on it, or with an account in this editor (panel Signatures).":
    "Chứng chỉ ký là trang cuối của tệp. Có thể kiểm tra bằng tệp này và mã tài liệu: không cần tài khoản tại địa chỉ in trên chứng chỉ ký, hoặc dùng tài khoản trong trình chỉnh sửa này (mục Chứng chỉ ký trong bảng có biểu tượng khiên).",
  "The certificate of signing is the last page of the file. It can be checked with this file and its document ID in this editor, with an account of this application (panel Signatures). No public address for checking is printed on it, because the server has none set up.":
    "Chứng chỉ ký là trang cuối của tệp. Có thể kiểm tra bằng tệp này và mã tài liệu trong trình chỉnh sửa này, với một tài khoản của ứng dụng (mục Chứng chỉ ký trong bảng có biểu tượng khiên). Chứng chỉ ký không in địa chỉ kiểm tra công khai nào, vì máy chủ chưa được thiết lập địa chỉ đó.",
  "The server recorded the IP address {ip}, its own local address: you signed on the computer that runs the server, or the server sits behind a proxy that does not pass on the address of the device. The certificate of signing says that it is a local address.":
    "Máy chủ ghi nhận địa chỉ IP {ip}, là địa chỉ nội bộ của chính máy chủ: bạn đã ký ngay trên máy đang chạy máy chủ, hoặc máy chủ nằm sau một proxy chưa chuyển tiếp địa chỉ của máy ký. Chứng chỉ ký có ghi rõ đây là địa chỉ nội bộ.",
  "The server recorded the IP address {ip}, an address on its local network: you signed from a device on the same network as the server, or the server sits behind a proxy on that network that does not pass on the address of the device. The certificate of signing says that it is an address on the server's local network.":
    "Máy chủ ghi nhận địa chỉ IP {ip}, là địa chỉ trong mạng nội bộ của máy chủ: bạn đã ký từ một thiết bị cùng mạng với máy chủ, hoặc máy chủ nằm sau một proxy trong mạng đó chưa chuyển tiếp địa chỉ của máy ký. Chứng chỉ ký có ghi rõ đây là địa chỉ trong mạng nội bộ của máy chủ.",
  "The downloaded file holds the document as it was when you pressed Sign and download. The changes you made since are not in it and stay unsaved in the editor.":
    "Tệp đã tải xuống chứa tài liệu như lúc bạn bấm Ký và tải xuống. Những thay đổi bạn thực hiện sau đó không có trong tệp và vẫn chưa được lưu trong trình chỉnh sửa.",
  "The editor now shows the signed file: its last page is the certificate of signing. If you edit it further, the copy you download is no longer the e-signed file.":
    "Trình chỉnh sửa đang hiển thị tệp đã ký: trang cuối là chứng chỉ ký. Nếu bạn chỉnh sửa tiếp, bản tải xuống sẽ không còn là tệp đã ký điện tử.",
  "The signed file was downloaded, but it could not be opened here: the editor still shows the document as it was.":
    "Tệp đã ký đã được tải xuống nhưng không mở được tại đây: trình chỉnh sửa vẫn hiển thị tài liệu như trước.",
  "You chose not to open the signed file here: the editor still shows the document as it was. The signed file was downloaded.":
    "Bạn đã chọn không mở tệp đã ký tại đây: trình chỉnh sửa vẫn hiển thị tài liệu như trước. Tệp đã ký đã được tải xuống.",

  // ---- what the e-signed file prints (esignLabels.js; the engine fills the {placeholders})
  "Document file": "Tệp tài liệu",
  "Number of pages": "Số trang",
  "Fingerprint before signing (SHA-256)": "Mã băm của tài liệu trước khi ký (SHA-256)",
  "Fingerprint of the copy prepared for signing (SHA-256)": "Mã băm của bản sao được chuẩn bị để ký (SHA-256)",
  "Browser": "Trình duyệt",
  "{browser} on {system}": "{browser} trên {system}",
  "Page {page} of {pages}": "Trang {page}/{pages}",
  "The signer confirmed: I agree to sign this document electronically.": "Người ký đã xác nhận: Tôi đồng ý ký điện tử tài liệu này.",
  "How to verify": "Cách kiểm tra",
  "With an account of {appName}: open this file in its PDF editor, panel Signatures (shield icon), section Certificate of signing. The file is checked against the server's record of document ID {docId}.":
    "Với tài khoản {appName}: mở tệp này trong trình chỉnh sửa PDF, bảng có biểu tượng khiên, mục Chứng chỉ ký. Tệp được đối chiếu với bản ghi trên máy chủ của mã tài liệu {docId}.",
  "Without an account: open {url} and choose this file.": "Không cần tài khoản: mở {url} rồi chọn tệp này.",
  "E-signed · Document ID: {docId}": "Đã ký điện tử · Mã tài liệu: {docId}",
  "E-signed by {name}": "Ký điện tử bởi {name}",
  "Document ID: {docId}": "Mã tài liệu: {docId}",
  "Document ID: assigned at signing": "Mã tài liệu: được cấp khi ký"
};
