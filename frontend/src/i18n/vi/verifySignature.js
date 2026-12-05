// Vietnamese dictionary: the public page /verify-signature (src/pages/VerifySignaturePage.jsx), on which anybody
// checks a certificate of signing without an account. The sentences of a result are shared with the editor
// and live in pdfEditorEsignVerify.js. Keys are the exact English texts used in the source; {placeholders}
// stay identical. Glossary: "Certificate of signing" = "Chứng chỉ ký", "Document ID" = "Mã tài liệu",
// "Verify" = "Kiểm tra", "tệp" = a file, "fingerprint" (SHA-256) = "mã băm" (as in the drawer and on the
// certificate page).
export default {
  "Verify a certificate of signing": "Kiểm tra chứng chỉ ký",
  "Check that a PDF file is exactly the file that was e-signed with a document ID. No account is needed.":
    "Kiểm tra xem một tệp PDF có đúng là tệp đã được ký điện tử với một mã tài liệu hay không. Không cần tài khoản.",
  "This is not a document ID. A document ID looks like DOC-XXXXX-XXXXX-XXXXX-XXXXX.":
    "Đây không phải là mã tài liệu. Mã tài liệu có dạng DOC-XXXXX-XXXXX-XXXXX-XXXXX.",
  "Use the document ID on the last certificate of signing (the last page). A file e-signed more than once carries the first ID at the foot of its pages.":
    "Hãy dùng mã tài liệu trên chứng chỉ ký cuối cùng (trang cuối). Tệp được ký điện tử nhiều lần chỉ in mã của lần ký đầu tiên ở chân các trang.",
  "This file carries the document ID {fileId}, not the ID that was checked.": "Tệp này mang mã tài liệu {fileId}, không phải mã vừa được kiểm tra.",
  "The signed PDF file": "Tệp PDF đã ký",
  "Drop the file here, or choose it.": "Thả tệp vào đây hoặc chọn tệp.",
  "Choose the file": "Chọn tệp",
  "Choose another file": "Chọn tệp khác",
  "Your file never leaves this browser: only its fingerprint (a SHA-256 hash) is sent to the server.":
    "Tệp của bạn không rời khỏi trình duyệt này: chỉ mã băm SHA-256 của tệp được gửi lên máy chủ.",
  "Calculating the fingerprint of the file: {percent}%": "Đang tính mã băm của tệp: {percent}%",
  "Fingerprint of the file": "Mã băm của tệp",
  "The file could not be read. Choose it again.": "Không đọc được tệp. Hãy chọn lại tệp.",
  "Fingerprint (SHA-256) that is sent:": "Mã băm (SHA-256) được gửi đi:",
  "Verify": "Kiểm tra",
  "Checking…": "Đang kiểm tra…",
  "Too many attempts from this connection. Wait a minute, then try again.":
    "Kết nối này đã thử quá nhiều lần. Hãy đợi một phút rồi thử lại.",
  "This is an electronic signature with a record kept by the server. It is not a digital signature made with a certificate.":
    "Đây là chữ ký điện tử có hồ sơ do máy chủ lưu giữ. Đây không phải là chữ ký số dùng chứng thư số."
};
