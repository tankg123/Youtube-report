// Vietnamese dictionary: PDF editor (/pdf), verification of a certificate of signing (e-sign):
// src/pages/pdfEditor/signing/esign/verify/** (the section "Certificate of signing" of the panel "Signatures",
// its banner, and the sentences of a result that the public page /verify-signature shares).
// Keys are the exact English texts used in the source (t("...") / tk("...")); {placeholders} stay identical.
// Glossary (BRIEF-ESIGN 2.1): "Certificate of signing" = "Chứng chỉ ký" (never "chứng thư số", which is the
// X.509 certificate), "Document ID" = "Mã tài liệu", "Signer" = "Người ký", "Signing email" = "Email ký",
// "IP address of the signing device" = "IP máy ký", "Signed at" = "Thời điểm ký", "Verify" = "Kiểm tra",
// "E-sign" = "Ký điện tử", "tệp" = a file. Some keys here are also printed on the certificate page (esignLabels.js:
// the name given by the signer, the scope of a local IP address: "(the server's own local address)", BRIEF-ROUND2
// D1, and "(address on the server's local network)", BRIEF-ROUND3 E1); they live in this slice only.
export default {
  // ---- the section and the banner
  "Certificate of signing": "Chứng chỉ ký",
  "Document ID": "Mã tài liệu",
  "Copy the document ID": "Sao chép mã tài liệu",
  "Copy": "Sao chép",
  "Copied": "Đã sao chép",
  "Try again": "Thử lại",
  "Show details": "Xem chi tiết",
  "You changed the document. The certificate of signing applies to the file as it was opened.":
    "Bạn đã thay đổi tài liệu. Chứng chỉ ký chỉ áp dụng cho tệp như lúc được mở.",
  "You changed the document: this applies to the file as it was opened.":
    "Bạn đã thay đổi tài liệu: kết quả này áp dụng cho tệp như lúc được mở.",
  "Certificate of signing {docId}: this file is exactly the file that was e-signed.":
    "Chứng chỉ ký {docId}: tệp này đúng là tệp đã được ký điện tử.",
  "Certificate of signing {docId}: this file is not the file that was e-signed.":
    "Chứng chỉ ký {docId}: tệp này không phải là tệp đã được ký điện tử.",
  "Certificate of signing {docId}: this server has no record of it. What is printed in the file is not confirmed.":
    "Chứng chỉ ký {docId}: máy chủ này không có bản ghi nào. Những gì in trong tệp không được xác nhận.",

  // ---- the answers of a check (shared with the public page)
  "Checking the certificate of signing…": "Đang kiểm tra chứng chỉ ký…",
  "This file is exactly the file that was e-signed with this ID.": "Tệp này đúng là tệp đã được ký điện tử với mã này.",
  "Compare these facts with the certificate of signing printed in the file.":
    "Hãy đối chiếu các thông tin này với trang chứng chỉ ký in trong tệp.",
  "This file is not the file that was e-signed with this ID.": "Tệp này không phải là tệp đã được ký điện tử với mã này.",
  "It was changed after the signing, or the ID was copied from another file.":
    "Tệp đã bị thay đổi sau khi ký, hoặc mã đã được sao chép từ một tệp khác.",
  "The signing with this ID was never completed.": "Lượt ký với mã này chưa từng được hoàn tất.",
  "This server has no certificate of signing with this ID.": "Máy chủ này không có chứng chỉ ký nào với mã này.",
  "What is printed in the file is not confirmed by this server.": "Những gì in trong tệp không được máy chủ này xác nhận.",
  "Sign in to check the certificate of signing.": "Hãy đăng nhập để kiểm tra chứng chỉ ký.",
  "The check could not be made.": "Không thể kiểm tra.",
  "The server could not be reached. Check the connection and try again.":
    "Không kết nối được với máy chủ. Hãy kiểm tra kết nối rồi thử lại.",
  "Too many checks in a short time. Wait a minute, then try again.":
    "Có quá nhiều lượt kiểm tra trong thời gian ngắn. Hãy đợi một phút rồi thử lại.",
  "The server could not answer. Try again later.": "Máy chủ không phản hồi được. Hãy thử lại sau.",
  "The server refused the check.": "Máy chủ đã từ chối yêu cầu kiểm tra.",

  // ---- what the server holds
  "Signer": "Người ký",
  "Name given by the signer": "Tên do người ký nhập",
  "Signing email": "Email ký",
  "(verified)": "(đã xác minh)",
  "Signed at": "Thời điểm ký",
  "Confirmed by the server at": "Thời điểm máy chủ xác nhận",
  "{time} in your time zone": "{time} theo múi giờ của bạn",
  "IP address of the signing device": "IP máy ký",
  "(the server's own local address)": "(địa chỉ nội bộ của chính máy chủ)",
  "(address on the server's local network)": "(địa chỉ trong mạng nội bộ của máy chủ)",
  "How the signature was made": "Cách tạo chữ ký",
  "Consent to sign electronically": "Đồng ý ký điện tử",
  "Recorded by the server": "Máy chủ đã ghi nhận",
  "The consent to sign electronically was given by the signer and recorded by the server.":
    "Sự đồng ý ký điện tử do người ký đưa ra và được máy chủ ghi nhận.",
  "Drawn by hand": "Vẽ tay",
  "Typed from the name": "Tạo tự động theo tên",
  "Uploaded image": "Ảnh tải lên",
  "Saved signature": "Chữ ký đã lưu",
  "Follows the certificate of signing": "Tiếp nối chứng chỉ ký",
  "This server has no certificate of signing with that ID.": "Máy chủ này không có chứng chỉ ký nào với mã đó.",
  "According to the signer, this signing started from exactly the file e-signed with that ID (that certificate of signing is complete).":
    "Theo người ký, lượt ký này bắt đầu từ đúng tệp đã được ký điện tử với mã đó (chứng chỉ ký đó đã hoàn tất).",
  "This signing did not start from exactly the file e-signed with that ID: that file was changed before this signing, or that certificate of signing was never completed.":
    "Lượt ký này không bắt đầu từ đúng tệp đã được ký điện tử với mã đó: tệp đó đã bị thay đổi trước lượt ký này, hoặc chứng chỉ ký đó chưa từng được hoàn tất.",
  "The email, the IP address and the times are recorded by the server. The name, how the signature was made and the certificate it follows are given by the signer.":
    "Email, địa chỉ IP và các thời điểm do máy chủ ghi nhận. Tên, cách tạo chữ ký và chứng chỉ ký được tiếp nối là do người ký cung cấp.",
  "A file e-signed more than once is checked with the document ID on its last certificate of signing (the last page), not with the ID at the foot of its pages.":
    "Tệp được ký điện tử nhiều lần phải được kiểm tra bằng mã tài liệu trên chứng chỉ ký cuối cùng (trang cuối), không phải mã ở chân các trang."
};
