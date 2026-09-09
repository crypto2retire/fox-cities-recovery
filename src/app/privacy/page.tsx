import Link from "next/link";

export default function PrivacyPage() {
  return (
    <div className="max-w-3xl mx-auto px-4 py-10 sm:py-14">
      <h1 className="text-3xl sm:text-4xl font-extrabold mb-2">Your Privacy</h1>
      <p className="text-gray-500 text-sm mb-8">Last updated: September 8, 2026</p>

      {/* The guarantee — lead with it */}
      <div className="bg-green-50 border border-green-200 rounded-xl p-6 sm:p-8 mb-10 text-center">
        <div className="text-4xl mb-3">🔒</div>
        <h2 className="text-2xl sm:text-3xl font-extrabold text-green-800 mb-2">
          We never sell your data.
        </h2>
        <p className="text-green-700 max-w-xl mx-auto">
          Not your email, not your phone number, not your reviews. We don&apos;t sell it, rent it,
          trade it, or hand it to advertisers. Your data is not our product.
        </p>
      </div>

      {/* The short version */}
      <section className="mb-10">
        <h2 className="text-xl font-bold mb-3">The short version</h2>
        <ul className="space-y-2 text-gray-700">
          {[
            "You can browse and search the public directory without an account.",
            "We run no tracking pixels, no analytics that profile you, and no third-party ad networks.",
            "We never sell, rent, or trade your personal information. We use service providers for research and verification delivery as described below.",
            "We collect information you provide, account and verification records, and public business evidence needed to review ownership claims.",
          ].map((item) => (
            <li key={item} className="flex items-start gap-2">
              <span className="text-green-600 mt-0.5">✓</span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* What we collect */}
      <section className="mb-10">
        <h2 className="text-xl font-bold mb-3">What we collect — and when</h2>

        <div className="bg-white rounded-xl shadow-sm border p-5 mb-4">
          <h3 className="font-semibold mb-1">Just browsing the site</h3>
          <p className="text-gray-600 text-sm">No account is required to browse the public directory. We do not use tracking pixels or behavioral profiling. Requests may be processed for security and rate limiting, including use of the request IP address.</p>
        </div>

        <div className="bg-white rounded-xl shadow-sm border p-5">
          <h3 className="font-semibold mb-1">When you leave a verified review</h3>
          <ul className="text-gray-600 text-sm space-y-1 mb-3">
            <li>• The display name from your signed-in account</li>
            <li>• Your star rating and written review</li>
            <li>• An optional job type (e.g. &quot;roof replacement&quot;)</li>
            <li>• The completed quote transaction used to confirm review eligibility</li>
          </ul>
          <p className="text-xs text-gray-400">
            The transaction link is stored privately and is <strong>never shown publicly</strong>.
            We do not collect a separate email address or phone number when you submit a review.
          </p>
        </div>

        <div className="bg-white rounded-xl shadow-sm border p-5 mt-4">
          <h3 className="font-semibold mb-1">When you create an account or request quotes</h3>
          <ul className="text-gray-600 text-sm space-y-1 mb-3">
            <li>• Your account name and email address</li>
            <li>• Your password, stored as a one-way password hash</li>
            <li>• Your project description and the businesses you selected</li>
            <li>• Project contact details you provide, such as your name, email, phone number, and address</li>
            <li>• Messages, hiring selection, and job-status confirmations</li>
          </ul>
          <p className="text-xs text-gray-400">
            Project contact information stays private until you explicitly select a business to receive it.
            Quote requests are limited to businesses you choose.
          </p>
        </div>

        <div className="bg-white rounded-xl shadow-sm border p-5 mt-4">
          <h3 className="font-semibold mb-1">When a business account claims a listing</h3>
          <p className="text-gray-600 text-sm mb-3">
            We record the claimant account, requested listing, and verification activity. Google Gemini
            researches public sources such as official business websites, social profiles, and government
            records to assess the business identity and find public business contacts. Listing details
            are supplied to Gemini for this research.
          </p>
          <p className="text-gray-600 text-sm">
            Research summaries, source links, eligible contacts, conflicts, questions, delivery and challenge
            records, administrator decisions, and audit history are stored privately for verification and
            dispute handling. Claimants see masked contact destinations. Public-source contact details
            are not published by the claim workflow, except where already displayed on the public listing.
          </p>
        </div>
      </section>

      {/* What we do with it */}
      <section className="mb-10">
        <h2 className="text-xl font-bold mb-3">What we do with your data</h2>
        <p className="text-gray-700 mb-3">
          Reviews are accepted only from signed-in customers whose transaction was confirmed complete
          by the hired business. The transaction link is used to establish eligibility and is not shown publicly.
        </p>
        <p className="text-gray-700">
          We do not process payments, so we never see or store payment card details.
        </p>
        <p className="text-gray-700 mt-3">
          Authorized administrators review ownership evidence and may approve, reject, or rescan a claim.
          Verification establishes control of a public contact associated with a business; it does not
          certify legal beneficial ownership. Email verification uses Resend, which receives the selected
          email address and verification message. SMS verification uses Telnyx Verify, which receives the
          selected phone number and processes verification delivery and code checks. These providers
          process the information needed to provide their services. Verification messages do not enroll
          recipients in marketing.
        </p>
      </section>

      {/* What we never do */}
      <section className="mb-10">
        <h2 className="text-xl font-bold mb-3">What we never do</h2>
        <ul className="space-y-2 text-gray-700">
          {[
            "Sell, rent, trade, or license your personal data to anyone.",
            "Run third-party trackers, analytics, or ad networks that build a profile of you.",
            "Hand your contact information to a business without your own explicit action.",
            "Use your data for advertising or cross-site behavioral targeting.",
          ].map((item) => (
            <li key={item} className="flex items-start gap-2">
              <span className="text-red-500 mt-0.5">✕</span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* Cookies */}
      <section className="mb-10">
        <h2 className="text-xl font-bold mb-3">Cookies</h2>
        <p className="text-gray-700">
          Browsing the public directory does not require a cookie. Consumer and business sign-ins use an
          HTTP-only account_session cookie; administrator sign-ins use a separate HTTP-only admin_session
          cookie. Both can last up to seven days and the relevant cookie is cleared when you log out of
          that session. These cookies use Secure in production and SameSite protection to support authentication.
        </p>
      </section>

      <section className="mb-10">
        <h2 className="text-xl font-bold mb-3">Ownership verification retention</h2>
        <p className="text-gray-700 mb-3">
          We do not automatically purge ownership claims or their audit records. We retain them for
          verification security and dispute handling until an administrator processes an authorized deletion
          request or a later written retention policy replaces this rule. There is no automatic deletion
          period in this initial policy.
        </p>
        <p className="text-gray-700">
          For verified or rejected claims, administrators can redact private verification material, including
          contact destinations and private research text. Source origins, eligibility and decision facts,
          decision notes, and security audit records remain. Redaction does not unlink an activated business
          account from its listing. Requests involving account linkage or records needed for security,
          disputes, or legal obligations require administrator review.
        </p>
      </section>

      {/* Third-party links */}
      <section className="mb-10">
        <h2 className="text-xl font-bold mb-3">Links to other websites</h2>
        <p className="text-gray-700">
          Our directory and resource pages link to external sites — contractor websites, FEMA, the
          Red Cross, and other organizations. When you click through to one of those sites, their
          privacy policy applies, not ours. We encourage you to review it.
        </p>
      </section>

      {/* Your rights */}
      <section className="mb-10">
        <h2 className="text-xl font-bold mb-3">Your rights</h2>
        <p className="text-gray-700 mb-2">You can ask us at any time to:</p>
        <ul className="space-y-1 text-gray-700">
          <li>• Tell you what information (if any) we hold about you</li>
          <li>• Correct any information we have</li>
          <li>• Request deletion of your review, account or project information, or private verification material</li>
        </ul>
        <p className="text-gray-600 text-sm mt-3">
          Email us with your request. We may need to verify your identity or authority before processing it.
          Some records may be retained for security, disputes, or legal obligations as described above.
        </p>
      </section>

      {/* Contact */}
      <section className="bg-gray-50 rounded-xl p-6">
        <h2 className="text-lg font-bold mb-2">Privacy questions?</h2>
        <p className="text-gray-600 text-sm mb-3">
          This site is run by people in the Fox Cities, not a faceless corporation. Reach us directly:
        </p>
        <a href="mailto:privacy@foxcitiesrecovery.com" className="btn-primary text-sm">
          ✉️ privacy@foxcitiesrecovery.com
        </a>
        <p className="text-xs text-gray-400 mt-4">
          <Link href="/" className="hover:text-gray-600">← Back to home</Link>
        </p>
      </section>
    </div>
  );
}
